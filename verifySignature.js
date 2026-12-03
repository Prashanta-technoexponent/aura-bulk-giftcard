const crypto = require('crypto');
const {validateToken} = require('./config');
  async function isClientAllowedForPartner(clientId, partnerId) {
    const key = `${clientId}\u0000${partnerId}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;

    const result = await pool.query(
      `SELECT 1
         FROM public.aura_giftcard_stores_config
        WHERE client_id = $1 AND partner_id = $2 AND active = TRUE
        LIMIT 1`,
      [clientId, partnerId]
    );
    const allowed = result.rowCount > 0;
    cache.set(key, allowed, allowed ? allowTtlMs : denyTtlMs);
    return allowed;
  }

function buildRawQueryString(event) {
  if (event?.rawQueryString !== undefined) {
    return event.rawQueryString; // v2.0
  }
  const mvParams = event?.multiValueQueryStringParameters;
  if (!mvParams) return "";
  return Object.entries(mvParams)
    .flatMap(([key, values]) => values.map(v => `${encodeURIComponent(key)}=${encodeURIComponent(v)}`))
    .join("&");
}

function verifySignature(req, res, next) {
  const authHeader = req.get("authorization");
  if (!authHeader) {
    return res.status(401).json({
      success: false,
      errorCode: "UNAUTHORIZED",
      message: "Missing Authorization header"
    });
  }
  const partnerId = req.get("partner-id");
  const clientId = authHeader.replace("Aura-HMAC ", "");
  const clientSecret = validateToken(clientId);
  const signature = req.get("x-Aura-Signature");
  const timestamp = req.get("x-Aura-Timestamp");
  const method = req.method;

  if (!clientSecret) {
    return res.status(401).json({
      success: false,
      errorCode: "UNAUTHORIZED",
      message: "Invalid Authorization header"
    });
  }        
 
  if (!partnerId) {
    return res.status(401).json({
      success: false,
      errorCode: "UNAUTHORIZED",
      message: "Missing Authorization header"
    });
  }
  
  const event = req.apiGateway?.event;
  const isV2 = !!event?.requestContext?.http;

  let stagePath = isV2
    ? event.requestContext.http.path
    : (event?.requestContext?.path || req.originalUrl);

  // IMPOS signs the full external path including the stage (/v1),
  // but HTTP API v2.0's requestContext.http.path omits it in this setup.
  // Add it back for signature purposes only — do NOT use stagePath for routing.
  if (isV2) {
    const stage = event.requestContext.stage;
    if (stage && stage !== '$default' && !stagePath.startsWith(`/${stage}/`) && stagePath !== `/${stage}`) {
      stagePath = `/${stage}${stagePath}`;
    }
  }

  const rawQuery = buildRawQueryString(event);
  const pathWithQuery = rawQuery ? `${stagePath}?${rawQuery}` : stagePath;

  console.log("isV2:", isV2, "pathWithQuery:", pathWithQuery);

  let bodyHash;
  if (req.rawBody) {
    try {
      const normalized = JSON.stringify(JSON.parse(req.rawBody));
      bodyHash = crypto.createHash('sha256').update(normalized).digest('hex');
    } catch (err) {
      bodyHash = crypto.createHash('sha256').update(req.rawBody).digest('hex');
    }
  } else {
    bodyHash = crypto.createHash('sha256').update("").digest('hex');
  }

  const canonicalString = `${method}\n${pathWithQuery}\n${timestamp}\n${bodyHash}`;
  const expectedSig = crypto.createHmac('sha256', clientSecret).update(canonicalString).digest('hex');

  console.log("Canonical string:", canonicalString);
  console.log("Expected signature:", expectedSig);
  console.log("Received signature:", signature);

  if (expectedSig !== signature) {
    console.log("===Signature mismatch===")
    return res.status(401).json({ success: false, errorCode: "UNAUTHORIZED", message: "Signature mismatch" });
  }
  console.log("===Signature matched=====")
  req.clientId=clientId || ''
  req.partner_id=partnerId || ''
  const now = Math.floor(Date.now() / 1000);

  console.log("BODY==>",JSON.stringify(req.rawBody,null,2))
  if (Math.abs(now - parseInt(timestamp, 10)) > 5000) {
    // return res.status(401)...
    //return res.status(401).json({ success: false, errorCode: "EXPIRED", message: "Signature expired" });

  }

  next();
}

module.exports = verifySignature;
