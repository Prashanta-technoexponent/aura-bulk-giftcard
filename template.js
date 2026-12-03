exports.getTemplate=()=>{
    return `
    
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">

  <style>
    @page {
      size: A5;
      margin: 0;
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      padding: 25px;
      font-family: Arial, sans-serif;
      background: #ffffff;
      color: #222;
    }

    .gift-card {
      height: 545px;
      border: 2px solid #222;
      border-radius: 16px;
      padding: 35px;
      text-align: center;
    }

    .title {
      font-size: 30px;
      font-weight: bold;
      margin-bottom: 35px;
    }

    .amount {
      font-size: 32px;
      font-weight: bold;
      margin: 25px 0;
    }

    .barcode {
      margin: 35px auto 15px;
      width: 325px;
    }

    .barcode img {
      width: 100%;
    }

    .card-id {
      font-size: 14px;
      letter-spacing: 2px;
      margin-bottom: 35px;
    }

    .wallet-button {
      display: inline-block;
      background: #222;
      color: white;
      text-decoration: none;
      padding: 14px 28px;
      border-radius: 6px;
      font-size: 15px;
    }

    .footer {
      margin-top: 35px;
      font-size: 11px;
      color: #777;
    }
  </style>
</head>

<body>
  <div class="gift-card">

    <div class="title">Gift Card</div>

    <div class="amount">
      {{currency}} {{denomination}}
    </div>

    <div class="barcode">
      <img src="{{barcodeDataUri}}" />
    </div>

    <div class="card-id">
      {{card_id}}
    </div>

    <a class="wallet-button" href="{{wallet_url}}">
      Add to Wallet
    </a>

    <div class="footer">
      Thank you for your purchase!
    </div>

  </div>
</body>
</html>

    
    `
}