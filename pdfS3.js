// PDF rendering, S3 upload and the batch ZIP.

const PDFDocument = require('pdfkit');
const bwip = require('bwip-js');


const { addAbortSignal } = require('node:stream');
const {
  PutObjectCommand,
  GetObjectCommand
} = require('@aws-sdk/client-s3');

const { Upload } = require('@aws-sdk/lib-storage');


async function generatePdf(card,wallet_url) {
  const barcode = await bwip.toBuffer({ bcid: 'code128', text: card.card_id, scale: 2, height: 12 });
  const doc = new PDFDocument({ size: 'A5', margin: 36 });
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.once('error', reject);
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.fontSize(24).text('Gift Card').moveDown();
    doc.fontSize(16).text(card.currency + ' ' + card.denomination).moveDown();
    doc.image(barcode, { fit: [325, 70] }).moveDown();
    doc.fontSize(10).text(card.card_id).moveDown();
    doc.fillColor('blue').text('Add to wallet', { link: wallet_url, underline: true });
    doc.end();
  });
}

async function storePdf(batch,card, s3, bucket) {
  const encrypted_id = randomBytes(16).toString('hex');
  
  const key = `batch/${batch.batch_id}/${card.asset_id}.pdf`;

  console.time(`S3_UPLOAD_${card.asset_id}`);

  try {
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: card.pdfBuffer,
        ContentType: 'application/pdf'
      })
    );

    console.timeEnd(`S3_UPLOAD_${card.asset_id}`);

    return key;

  } catch (error) {
    console.error('S3 PDF upload failed:', {
      assetId: card.asset_id,
      errorName: error.name,
      message: error.message,
      attempts: error.$metadata?.attempts
    });

    throw error;
  }
}



async function archiveBatch(batch, cards, s3, bucket) {
  const { default: ZipStream } = await import('zip-stream');

  const zip = new ZipStream({
    zlib: { level: 3 }
  });

  const controller = new AbortController();

  const key = `batch/${batch.batch_id}/master.zip`;

  // SDK v3 multipart upload
  const upload = new Upload({
    client: s3,
    params: {
      Bucket: bucket,
      Key: key,
      Body: zip,
      ContentType: 'application/zip'
    },
    queueSize: 2,
    partSize: 5 * 1024 * 1024,
    leavePartsOnError: false
  });

  function stop(error) {
    if (!controller.signal.aborted) {
      controller.abort(error);
    }

    if (!zip.destroyed) {
      zip.destroy(error);
    }

    upload.abort();
  }

  zip.on('error', error => {
    stop(error);
  });

  const timeout = setTimeout(() => {
    stop(new Error('Batch ZIP upload timeout'));
  }, 240000);

  try {
    // Start uploading while ZIP is being generated
    const uploadPromise = upload.done();

    const zipPromise = (async () => {

      for (const card of cards) {
        controller.signal.throwIfAborted();

        // SDK v3: Download PDF from S3
        const response = await s3.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: card.pdf_s3_key
          }),
          {
            abortSignal: controller.signal
          }
        );

        if (!response.Body) {
          throw new Error(
            `PDF not found for card ${card.seq_no}`
          );
        }

        const body = addAbortSignal(
          controller.signal,
          response.Body
        );

        // Add downloaded PDF to ZIP
        await new Promise((resolve, reject) => {

          body.once('error', reject);

          zip.entry(
            body,
            {
              name: `card-${card.seq_no}.pdf`
            },
            error => {
              if (error) {
                reject(error);
              } else {
                resolve();
              }
            }
          );

        });
      }

      controller.signal.throwIfAborted();

      zip.finalize();
    })();

    await Promise.all([
      uploadPromise,
      zipPromise
    ]);

    return key;

  } catch (error) {
    stop(error);
    throw error;

  } finally {
    clearTimeout(timeout);
  }
}


module.exports = { generatePdf, storePdf, archiveBatch };
