// Corrected version of your pdfkit script. Run: node test-pdf-fixed.js   -> writes test-output.pdf (and uploads to S3 if UPLOAD=1)
require('dotenv').config();

const fs = require('fs');
const PDFDocument = require('pdfkit');
const axios = require('axios');
const bwipjs = require('bwip-js');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

async function generatePdf(data) {
  // Logo first (optional, PNG/JPEG only)
  let logo = null;
  if (data.logoUrl) {
    try {
      const response = await axios.get(data.logoUrl, { responseType: 'arraybuffer', timeout: 5000 });
      logo = Buffer.from(response.data);
    } catch (err) {
      console.error('Logo load error:', err.message);
    }
  }

  const barcodePng = await bwipjs.toBuffer({ bcid: 'code128', text: data.cardId, scale: 3, height: 12, includetext: false });

  // margin 0: pdfkit's default margins were what shifted your centred text to the left
  const doc = new PDFDocument({ size: 'A4', margin: 0 });
  const chunks = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const W = doc.page.width;
  const H = doc.page.height;
  const S = W / 924;                       // positions below were measured on a 924 px wide preview
  const p = v => v * S;

  // Always sets font, size and colour, and always gives a full page width (so nothing inherits from the last text)
  const line = (str, { cy, size, font = 'Helvetica', color = '#000000', x = 0, w = W, align = 'center', spacing = 0 }) =>
    doc.font(font).fontSize(size).fillColor(color)
      .text(str, x, p(cy) - size * 0.55, { width: w, align, characterSpacing: spacing, lineBreak: false });

  // Page + white card
  doc.rect(0, 0, W, H).fill('#f4f4f4');
  doc.roundedRect(p(114), p(35), p(698), p(1027), p(16)).fill('#ffffff');

  // Heading on two fixed lines (your 450 pt width broke it as "received a / Gift Card")
  line('Congratulations, you have', { cy: 105, size: 22, font: 'Helvetica-Bold', color: '#111111', x: p(160), w: p(600), align: 'left' });
  line('received a Gift Card', { cy: 152, size: 22, font: 'Helvetica-Bold', color: '#111111', x: p(160), w: p(600), align: 'left' });
  line('Enjoy your new gift card! Redeemable at any Aura venue.', { cy: 214, size: 11, color: '#555555', x: p(160), w: p(600), align: 'left' });

  // Dark card, label, centred logo
  doc.roundedRect(p(219), p(269), p(488), p(290), p(30)).fill('#213443');
  line('GIFT CARD', { cy: 299, size: 10, font: 'Helvetica-Bold', color: '#ffffff', x: p(241), w: p(300), align: 'left', spacing: 2.5 });
  if (logo) {
    // Square box centred on the card: your fit [180, 90] made the logo small and left-aligned
    doc.image(logo, p(360), p(323), { fit: [p(204), p(204)], align: 'center', valign: 'center' });
  }

  // Amount: no "$" in the design
  line('Amount', { cy: 596, size: 9, color: '#666666' });
  line(String(data.amount), { cy: 636, size: 27, font: 'Helvetica-Bold', color: '#111111' });

  // Instructions (wording from the original design)
  line('Print this email and bring it to the venue to redeem, or click the link below to add it to your', { cy: 692, size: 10, color: '#444444' });
  line('Mobile Wallet.', { cy: 716, size: 10, color: '#444444' });

  // Card id box
  doc.lineWidth(0.8).strokeColor('#000000').rect(p(331), p(751), p(263), p(37)).stroke();
  let idSize = 9.5;
  doc.font('Helvetica-Bold');
  while (idSize > 6 && doc.fontSize(idSize).widthOfString(data.cardId, { characterSpacing: 0.8 }) > p(263) - 12) idSize -= 0.5;
  line(data.cardId, { cy: 770, size: idSize, font: 'Helvetica-Bold', spacing: 0.8 });

  // Barcode: fixed small box (your fit [320, 60] was too tall and left-aligned)
  doc.image(barcodePng, p(300), p(805), { width: p(326), height: p(37) });

  // Wallet button: black rounded box instead of blue underlined text
  doc.roundedRect(p(357), p(859), p(210), p(47), p(8)).fill('#111111');
  line('Add to Mobile Wallet', { cy: 882, size: 10.5, font: 'Helvetica-Bold', color: '#ffffff' });
  doc.link(p(357), p(859), p(210), p(47), data.walletUrl);

  // Footer: regular weight (your footer inherited Helvetica-Bold from the card id)
  line('Gift cards redeemable in venue only.', { cy: 950, size: 9, color: '#666666' });
  doc.lineWidth(0.8).strokeColor('#e0e0e0').moveTo(p(114), p(982)).lineTo(p(812), p(982)).stroke();
  line('View Aura Venues', { cy: 1022, size: 10, color: '#111111' });
  doc.link(p(380), p(1005), p(164), p(34), 'https://auraloyalty.com.au');

  doc.end();
  return done;
}

(async () => {
  console.time('PDF Generation');
  const pdfBuffer = await generatePdf({
    amount: '25.00',
    cardId: 'TEST-YJGH-F4HJ-91Y42-27JE',
    walletUrl: 'https://pass.auraloyalty.com.au',
    logoUrl: 'https://s3.ap-southeast-2.amazonaws.com/assets.aura.club/merchants/lcb.png'
  });
  console.timeEnd('PDF Generation');

  fs.writeFileSync('test-output.pdf', pdfBuffer);
  console.log('Saved test-output.pdf');

  if (process.env.UPLOAD === '1') {
    const s3 = new S3Client({ region: process.env.AWS_REGION });
    const key = 'batch/123444/asset-00145412112.pdf';
    await s3.send(new PutObjectCommand({
      Bucket: process.env.BULK_ASSET_BUCKET, Key: key, Body: pdfBuffer, ContentType: 'application/pdf'
    }));
    console.log('Uploaded:', key);
  }
})().catch(error => { console.error(error); process.exit(1); });