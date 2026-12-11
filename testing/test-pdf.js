const fs = require('fs');


require('dotenv').config();

const puppeteer = require('puppeteer');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

const s3 = new S3Client({
  region: process.env.AWS_REGION
});



const { getTemplate } = require('../template');
const html = getTemplate();
async function htmlToPdf(html) {
  console.time('PDF Generation');

  const browser = await puppeteer.launch({
    headless: true
  });

  const page = await browser.newPage();

  await page.setContent(html, {
    waitUntil: 'domcontentloaded'
  });

  const pdfBuffer = await page.pdf({
    format: 'A4',
    printBackground: true
  });

  await browser.close();

  console.timeEnd('PDF Generation');

  return pdfBuffer;
}

async function uploadPdf(html, batchId, assetId) {
  html=html.replace('{{denomination}}', '100.00').replace('{{card_id}}', 'TEST1234567890').replace('{{barcode}}', 'TEST1234567890').replace('{{wallet_url}}', 'https://pass.auraloyalty.com.au/#/wallet/e6e36b1898fd17c490bb931a3b417c0452ef94fbbc90da946a539cf38f94ca21');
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
  await uploadPdf(html, 123444, 'asset-00145454');
})();