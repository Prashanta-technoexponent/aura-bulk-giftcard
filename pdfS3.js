// PDF rendering, S3 upload and the batch ZIP.


const bwip = require('bwip-js');
const { addAbortSignal, PassThrough } = require('node:stream');


const {
  PutObjectCommand,
  GetObjectCommand
} = require('@aws-sdk/client-s3');
//const PDFDocument = require('pdfkit');

const { Upload } = require('@aws-sdk/lib-storage');
const { getTemplate } = require('./template');


let partner_key = process.env.ENV==='DEV' ? 'UAT/' : ''

const batchLogoCache = new Map();

async function getLogoBuffer(batchId, url) {
  if (!url) return null;

  let batchCache = batchLogoCache.get(batchId);

  if (!batchCache) {
    batchCache = new Map();
    batchLogoCache.set(batchId, batchCache);
  }

  if (batchCache.has(url)) {
    return batchCache.get(url);
  }

  const promise = (async () => {
    try {
      console.log('Downloading logo:', { batchId, url });

      const response = await fetch(url, {
        signal: AbortSignal.timeout(30000),
      });

      const contentType = response.headers.get('content-type') || '';

      if (!response.ok || !/^image\/(png|jpe?g)$/i.test(contentType)) {
        return null;
      }

      return Buffer.from(await response.arrayBuffer());

    } catch (error) {
      console.warn('Logo download failed:', error.message);
      return null;
    }
  })();

  batchCache.set(url, promise);

  return promise;
}

// pdfkit replacement for htmlToPdf: draws the card from the same values the template used.
// Positions were measured on a 924 px wide preview of the design and scaled to the A4 page.
async function renderPdf(values, card) {
  const barcodePng = Buffer.from(values.barcode_base64, 'base64');
  const { default: PDFDocument } = await import('pdfkit');
  // Logo is optional: PNG/JPEG only, any failure just skips it
 
  const logo = await getLogoBuffer(
    card.batch_id,
    values.complimentary_logo_url
  );

  return new Promise((resolve, reject) => {

 
    // margin 0: the default margins shift centred text to the left
    const doc = new PDFDocument({ size: 'A4', margin: 0 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width;
    const H = doc.page.height;
    const S = W / 924;                 // preview pixels -> PDF points
    const p = v => v * S;

    // One line of text, vertically centred on cy (preview pixels).
    // Always sets font, size and colour so nothing is inherited from the previous line.
    const line = (str, { cy, size, font = 'Helvetica', color = '#000000', x = 0, w = W, align = 'center', spacing = 0 }) => {
      doc.font(font).fontSize(size).fillColor(color)
        .text(str, x, p(cy) - size * 0.55, { width: w, align, characterSpacing: spacing, lineBreak: false });
    };

    // Page and white card
    doc.rect(0, 0, W, H).fill('#f4f4f4');
    doc.roundedRect(p(114), p(35), p(698), p(1027), p(16)).fill('#ffffff');

    // Heading and intro
    line(`${values.complimentary_pdf_title}`, { cy: 105, size: 22, font: 'Helvetica-Bold', color: '#111111', x: p(160), w: p(600), align: 'left' });
    
    line(`${values.complimentary_pdf_sub_title}`, { cy: 214, size: 11, color: '#555555', x: p(160), w: p(600), align: 'left' });

   

    
    // Logo only, centered without background
      // Larger logo aligned with subtitle
    // Larger logo with adjusted left alignment
    // Gift card image reduced to 75%, centered
    if (logo) {
      try {
        doc.image(logo, p(199.5), p(272.5), {
          fit: [p(525), p(285)],
          align: 'center',
          valign: 'center'
        });
      } catch (error) {
        console.warn('Logo could not be drawn:', error.message);
      }
    }



    // Amount (no currency symbol, as in the design)
    line('Amount', { cy: 596, size: 9, color: '#666666' });
    line('$'+ String(values.denomination), { cy: 636, size: 27, font: 'Helvetica-Bold', color: '#111111' });

    // Instructions
    line('Print this email and bring it to the venue to redeem, ', { cy: 692, size: 10, color: '#444444' });
    line('or click the link below to add it to your Mobile Wallet.', { cy: 716, size: 10, color: '#444444' });

    // Card id in a box (font shrinks if the id is long)
    doc.lineWidth(0.8).strokeColor('#000000').rect(p(331), p(751), p(263), p(37)).stroke();
    let idSize = 9.5;
    doc.font('Helvetica-Bold');
    while (idSize > 6 && doc.fontSize(idSize).widthOfString(String(values.card_id), { characterSpacing: 0.8 }) > p(263) - 12) idSize -= 0.5;
    line(String(values.card_id), { cy: 770, size: idSize, font: 'Helvetica-Bold', color: '#000000', spacing: 0.8 });

    // Barcode
    doc.image(barcodePng, p(300), p(805), { width: p(326), height: p(37) });

  
    // Wallet button (clickable)
      doc.roundedRect(p(357), p(859), p(210), p(47), p(8)).fill('#111111');
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#ffffff');
      const textY = p(859) + (p(47) - doc.currentLineHeight()) / 2;
      doc.text('Add to Mobile Wallet', p(357), textY, {
        width: p(210),
        align: 'center',
        lineBreak: false
      });
      doc.link(p(357), p(859), p(210), p(47), String(values.wallet_url));



    
    // Footer
    line('Gift cards redeemable in venue only.', { cy: 950, size: 9, color: '#666666' });
    doc.lineWidth(0.8).strokeColor('#e0e0e0').moveTo(p(114), p(982)).lineTo(p(812), p(982)).stroke();
    line(`${values.complimentary_pdf_store_text}`, { cy: 1022, size: 10, color: '#111111' });
    doc.link(p(380), p(1005), p(164), p(34), `${values.complimentary_pdf_store_url}` || 'https://auraloyalty.com.au');

    doc.end();
  });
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
    complimentary_store_name: card.complimentary_store_name,
    complimentary_pdf_title: card.complimentary_pdf_title,
    complimentary_pdf_sub_title: card.complimentary_pdf_sub_title,
    complimentary_pdf_store_url : card.complimentary_pdf_store_url,
    complimentary_pdf_store_text : card.complimentary_pdf_store_text    
  };
console.log('Template values:', {...values, barcode_base64: '...'});

  const pdfBuffer = await renderPdf(values, card);

 
  const key = `${partner_key}${card.partner_id}/batch/${batch.batch_id}/${card.asset_id}.pdf`;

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
  
 
  const key = `${partner_key}${batch.partner_id}/batch/${batch.batch_id}/master.zip`;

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

function clearBatchLogoCache(batchId = null) {
  if (batchId) {
    batchLogoCache.delete(batchId);
  } else {
    batchLogoCache.clear();
  }
}
module.exports = {  storePdf, archiveBatch, clearBatchLogoCache };
