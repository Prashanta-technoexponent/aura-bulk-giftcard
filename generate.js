const fs = require('fs');




const puppeteer = require('puppeteer');
const { getTemplate } = require('./template');
const html = getTemplate();
async function htmlToPdf(html) {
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

  return pdfBuffer;
}


(async () => {
  const pdf = await htmlToPdf(html);
  fs.writeFileSync('test.pdf', pdf);
})();