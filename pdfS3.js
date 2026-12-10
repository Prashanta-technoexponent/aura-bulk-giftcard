// PDF rendering, S3 upload and the batch ZIP.

const PDFDocument = require('pdfkit');
const bwip = require('bwip-js');
const { addAbortSignal, PassThrough } = require('node:stream');


const {
  PutObjectCommand,
  GetObjectCommand
} = require('@aws-sdk/client-s3');
const puppeteer = require('puppeteer'); // add at the top

const { Upload } = require('@aws-sdk/lib-storage');
const { getTemplate } = require('./template');




async function htmlToPdf(html) {
  const browser = await puppeteer.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: 15000 });
    return Buffer.from(await page.pdf({ format: 'A4', printBackground: true }));
  } finally {
    await browser.close(); // closes even if rendering fails
  }
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function storePdf(batch, card, data, s3, bucket) {
  const { walletUrl } = data;
  if (!walletUrl) throw new Error(`Wallet URL missing for asset ${card.asset_id}`);

  const barcode = card.barcode_base64 || (await bwip.toBuffer({
    bcid: 'code128',
    text: String(card.card_id),
    scale: 3,
    height: 12
  })).toString('base64');

  const values = {
    denomination: card.denomination,
    card_id: card.card_id,
    barcode_base64: barcode,
    wallet_url: walletUrl,
    complimentary_logo_url: card.complimentary_logo_url,
  };
console.log('Template values:', {...values, barcode_base64: '...'});
  // Fills every {{NAME}} that has a value above
  const html = getTemplate().replace(/\{\{(\w+)\}\}/g,
    (match, name) => name in values ? escapeHtml(values[name]) : match);

  const pdfBuffer = await htmlToPdf(html);
  //const key = `batch/${batch.batch_id}/${card.asset_id}.pdf`;
  const key = `${card.partner_id}/batch/${batch.batch_id}/${card.asset_id}.pdf`;

  try {
    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: pdfBuffer,
      ContentType: 'application/pdf'
    }));
    console.log('Uploaded:', key);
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

function maskedName(key) {
  const name = key.split('/').pop().replace(/\.pdf$/i, '');
  return `${name.slice(0, 4)}XXXXXXXX${name.slice(-4)}.pdf`;
}


async function archiveBatch(batch, cards, s3, bucket) {
  const { default: ZipStream } = await import('zip-stream');

  const zip = new ZipStream({
    zlib: { level: 3 }
  });
 const output = new PassThrough();
  output.on('error', () => {}); // the error is handled by the upload and zip promises
  zip.pipe(output);
  const controller = new AbortController();

  const key = `${batch.partner_id}/batch/${batch.batch_id}/master.zip`;

  // SDK v3 multipart upload
  const upload = new Upload({
    client: s3,
    params: {
      Bucket: bucket,
      Key: key,
      Body: output,
      ContentType: 'application/zip'
    },
    queueSize: 2,
    partSize: 5 * 1024 * 1024,
    leavePartsOnError: false
  });

   function stop(error) {
    if (!controller.signal.aborted) controller.abort(error);
    if (!zip.destroyed) zip.destroy(error);
    if (!output.destroyed) output.destroy(error);
    upload.abort().catch(() => {});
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
            const usedNames = new Set();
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
        let name = maskedName(card.pdf_s3_key);
        if (usedNames.has(name)) name = name.replace('.pdf', `-${card.seq_no}.pdf`);
        usedNames.add(name);

        await new Promise((resolve, reject) => {

          body.once('error', reject);

          zip.entry(
            body,
            {
              name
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
 console.log('Uploaded master ZIP:', key);
    return key;

  } catch (error) {
    stop(error);
    throw error;

  } finally {
    clearTimeout(timeout);
  }
}


module.exports = {  storePdf, archiveBatch };
