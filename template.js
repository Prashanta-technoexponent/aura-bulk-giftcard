
exports.getTemplate = () => {
    return `
  <!DOCTYPE html>
  <html>
  <head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Aura Gift Card</title>
  </head>
  
  <body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;">
  
  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f5f5;">
  <tr>
  <td align="center">
  
  <table
      width="600"
      cellpadding="0"
      cellspacing="0"
      border="0"
      style="
          max-width:600px;
          background:#ffffff;
          margin:30px auto;
          border-radius:10px;
          overflow:hidden;
      "
  >
      <!-- HEADER -->
      <tr>
          <td style="padding:40px 40px 20px 40px;">
  
              <h1 style="
                  margin:0;
                  color:#111111;
                  font-size:34px;
                  font-weight:700;
                  line-height:1.2;
              ">
                  Congratulations, you have received a Gift Card
              </h1>
  
          </td>
      </tr>
  
      <!-- INTRO -->
      <tr>
          <td style="padding:0 40px 30px 40px;">
              <p style="
                  margin:0;
                  color:#444;
                  font-size:16px;
                  line-height:24px;
              ">
                  Enjoy your new gift card! Redeemable at any Aura venue.
              </p>
          </td>
      </tr>
  
      <!-- GIFT CARD -->
    <!-- GIFT CARD -->
  <tr>
      <td align="center" style="padding:5px 30px;">
          <table
              width="420"
              cellpadding="0"
              cellspacing="0"
              border="0"
              style="
                  background:#1f3340;
                  border-radius:20px;
                  overflow:hidden;
                  box-shadow:0 4px 15px rgba(0,0,0,.15);
              "
          >
              <tr>
                  <td style="
                      padding:18px 20px 0;
                      color:#ffffff;
                      font-size:14px;
                      font-weight:700;
                      letter-spacing:3px;
                  ">
                      GIFT CARD
                  </td>
              </tr>
  
              <tr>
                  <td align="center" style="padding:10px 20px 25px;">
                      <img
                          src="{{complimentary_logo_url}}"
                          alt="Gift Card"
                          style="
                              display:block;
                              width:180px;
                              max-width:100%;
                              height:auto;
                              border:0;
                          "
                      />
                  </td>
              </tr>
          </table>
      </td>
  </tr>
  
  <!-- AMOUNT -->
  <tr>
      <td align="center" style="padding-top:20px;">
          <div style="
              color:#666;
              font-size:13px;
          ">
              Amount
          </div>
  
          <div style="
              font-size:36px;
              font-weight:700;
              color:#111;
              margin-top:5px;
          ">
              {{denomination}}
          </div>
      </td>
  </tr>
  
  <!-- DESCRIPTION -->
  <tr>
      <td style="padding:18px 40px 5px;">
          <p style="
              margin:0;
              color:#444;
              line-height:20px;
              text-align:center;
              font-size:13px;
          ">
              Print this email and bring it to the venue to redeem,
              or click the link below to add it to your Mobile Wallet.
          </p>
      </td>
  </tr>
  
  <!-- CARD CODE -->
  <tr>
      <td align="center" style="padding-top:15px;">
          <span style="
              display:inline-block;
              border:1px solid #000;
              padding:8px 15px;
              font-size:12px;
              font-weight:bold;
              letter-spacing:1px;
          ">
              {{card_id}}
          </span>
      </td>
  </tr>
  
  <!-- BARCODE -->
  <tr>
      <td align="center" style="padding:15px 30px;">
          <img
              src="data:image/png;base64,{{barcode_base64}}"
              alt="Gift Card Barcode"
              style="
                  width:280px;
                  max-width:100%;
                  display:block;
                  margin:auto;
                  height:auto;
              "
          />
      </td>
  </tr>
  
  <!-- WALLET BUTTON -->
  <tr>
      <td align="center">
          <a
              href="{{wallet_url}}"
              style="
                  background:#111111;
                  color:#ffffff;
                  text-decoration:none;
                  padding:12px 22px;
                  border-radius:6px;
                  display:inline-block;
                  font-size:14px;
                  font-weight:600;
              "
          >
              Add to Mobile Wallet
          </a>
      </td>
  </tr>
  
  
      <!-- FOOTER TEXT -->
      <tr>
          <td style="padding:30px 40px 20px;">
              <p style="
                  text-align:center;
                  color:#666;
                  font-size:13px;
                  margin:0;
              ">
                  Gift cards redeemable in venue only.
              </p>
          </td>
      </tr>
  
      <!-- FOOTER -->
      <tr>
          <td style="
              border-top:1px solid #e5e5e5;
              padding:25px;
              text-align:center;
          ">
  
              <a
                  href="https://auraloyalty.com.au"
                  style="
                      color:#111;
                      text-decoration:none;
                      font-size:14px;
                  "
              >
                  View Aura Venues
              </a>
  
          </td>
      </tr>
  
  </table>
  
  </td>
  </tr>
  </table>
  
  </body>
  </html>
  
  `;
  };