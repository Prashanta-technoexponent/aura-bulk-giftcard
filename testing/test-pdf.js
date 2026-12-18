const fs = require('node:fs');
const path = require('node:path');

const {
  storePdf,
  clearBatchLogoCache
} = require('../pdfS3');

// Test batch
const batch = {
  batch_id: '11111111-1111-4111-8111-111111111111',
  partner_id: 'TEST-PARTNER'
};

// Test card
const card = {
  asset_id: '22222222-2222-4222-8222-222222222222',
  batch_id: batch.batch_id,
  partner_id: batch.partner_id,

  card_id: 'TEST-RLLA-SYYO-IUCGD-M5WX',
  denomination: '23.00',

  // Replace with your actual logo URL
  complimentary_logo_url: 'https://complimentary-giftcard-aura.teexponent.com/wp-content/uploads/2026/12/frothcraftbrewery-giftcard-artwork.png',

  complimentary_store_name: 'Froth Craft Brewing',

  complimentary_pdf_title:
    'Congratulations, you have received a complimentary Gift Card.',

  complimentary_pdf_sub_title:
    'Enjoy your gift card! Redeemable at any Froth Craft Brewing venue.',

  complimentary_pdf_store_url: 'https://auraloyalty.com.au',
  complimentary_pdf_store_text:"Click to find Froth Craft Brewing venues"
};

// Mock S3 client
const mockS3 = {
  async send(command) {
    const { Key, Body } = command.input;

    const outputPath = path.join(__dirname, 'test-gift-card.pdf');

    fs.writeFileSync(outputPath, Body);

    console.log('Mock S3 upload:', Key);
    console.log('PDF saved locally:', outputPath);

    return {
      $metadata: {
        httpStatusCode: 200
      }
    };
  }
};

async function main() {
  try {
    await storePdf(
      batch,
      card,
      {
        walletUrl: 'https://example.com/wallet/test-card'
      },
      mockS3,
      'test-bucket'
    );

    console.log('PDF generation successful');

  } catch (error) {
    console.error('PDF generation failed:', error);

  } finally {
    clearBatchLogoCache(batch.batch_id);
    console.log('Logo cache cleared');
  }
}

main();