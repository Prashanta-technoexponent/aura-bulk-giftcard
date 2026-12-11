require('dotenv').config();

const pdf = require('html-pdf');

const {
  S3Client,
  PutObjectCommand
} = require('@aws-sdk/client-s3');

const s3 = new S3Client({
  region: process.env.AWS_REGION
});

const { getTemplate } = require('../template');

function htmlToPdf(html) {
  return new Promise((resolve, reject) => {
    pdf.create(html, {
      format: 'A4',
      orientation: 'portrait',
      border: '0'
    }).toBuffer((err, buffer) => {
      if (err) {
        reject(err);
      } else {
        resolve(buffer);
      }
    });
  });
}

async function uploadPdf(html, batchId, assetId) {
  html = html
    .replace('{{denomination}}', '100.00')
    .replace('{{card_id}}', 'TEST1234567890')
    .replace('{{wallet_url}}', 'https://pass.auraloyalty.com.au')
    .replace(
      '{{complimentary_logo_url}}',
      'https://s3.ap-southeast-2.amazonaws.com/assets.aura.club/merchants/lcb.png'
    );

  const pdfBuffer = await htmlToPdf(html);

  const key = `batch/${batchId}/${assetId}.pdf`;

  await s3.send(
    new PutObjectCommand({
      Bucket: process.env.BULK_ASSET_BUCKET,
      Key: key,
      Body: pdfBuffer,
      ContentType: 'application/pdf'
    })
  );

  console.log('Uploaded:', key);

  return key;
}

(async () => {
  const html = getTemplate();

  await uploadPdf(
    html,
    123444,
    'asset-00145454'
  );
})();