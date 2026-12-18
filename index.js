
require('dotenv').config();

const { Pool } = require("pg");
const express = require("express");
const serverless = require("serverless-http");

const app = express();
const crypto = require("crypto");
const axios = require("axios");
const bwipjs = require('bwip-js');

const SERVER_ERROR={ success: false, "errorCode": "SYSTEM_ERROR", "errorMessage": "Internal server error" }

const PUBLIC_BASE_URL ='https://n3t3t3w4sg.execute-api.ap-southeast-2.amazonaws.com/v1'

const { LambdaClient } = require('@aws-sdk/client-lambda');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');

const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');


const { runFailedOnly } = require('./failedWorker');

const s3 = new S3Client({ region: process.env.AURA_AWS_REGION });
const DOWNLOAD_URL_SECONDS = 15 * 60;
const lambda = new LambdaClient({
  region: process.env.AURA_AWS_REGION
});

const bulkLambda = new LambdaClient({
  maxAttempts: 1, // same as v2 maxRetries: 0
  requestHandler: { connectionTimeout: 1000, requestTimeout: 2500, throwOnRequestTimeout: true },
});
const PASS_API_URL = process.env.PASS_API_URL || 'https://pass.auraloyalty.com.au';

const ISSUING_PARTNER='Aura'
// Retain the raw request body on req.rawBody for audit logging fidelity
// (not used for signature verification anymore, just so logAudit captures
// exactly what was received on the wire).
app.use(express.json({
  limit: "10mb",
  verify: (req, res, buf) => {
    req.rawBody = buf.toString("utf8");
  },
}));

app.use((req, res, next) => {
  const fullUrl = req.protocol + "://" + req.get("Host") + req.originalUrl;
  console.log("Full URL:===>", fullUrl);
  req.fullUrl = fullUrl;
  next();
});


// Set up the PostgreSQL connection pool
// const pool = new Pool({
//   user: process.env.DB_USER,
//   host: process.env.HOST,
//   database: process.env.DBNAME,
//   password: process.env.DB_PASSWORD,
//   port: process.env.PORT,
// });

const pool = new Pool({
  user: process.env.ENV ==='DEV' ? process.env.DB_USER_DEV : process.env.DB_USER,
  host: process.env.ENV ==='DEV' ? process.env.HOST_DEV : process.env.HOST,
  database: process.env.ENV ==='DEV' ? process.env.DBNAME_DEV : process.env.DBNAME,
  password: process.env.ENV ==='DEV' ? process.env.DB_PASSWORD_DEV : process.env.DB_PASSWORD,
  port: process.env.ENV ==='DEV' ? process.env.PORT_DEV : process.env.PORT,
  // Each Lambda instance runs one event at a time, so a small pool is enough.
  max: Number(process.env.DB_POOL_MAX || 2),
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 10000,
});
console.log("process.env.ENV ",process.env.ENV)
// An idle connection dropped by the server must not crash the process.
pool.on('error', (error) => console.warn('Idle database connection error', error.code || error.message));


const verifySignature  = require("./verifySignature");
const { createGiftCardBatch, BatchError, dispatchBatch, getWalletToken } = require("./util");
const { runBulkSweep } = require("./worker");


// ------------------------------------------------------------ small cache
const allowTtlMs = 60_000;   // how long "allowed" is remembered
const denyTtlMs = 15_000;    // how long "denied" is remembered

class TtlCache {
  constructor(max = 1000) { this.max = max; this.map = new Map(); }
  get(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.exp < Date.now()) { this.map.delete(key); return undefined; }
    return e.val;
  }
  set(key, val, ttlMs) {
    this.map.delete(key);                                                  // refresh position, no needless eviction
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value); // evict oldest
    this.map.set(key, { val, exp: Date.now() + ttlMs });
  }
}
const cache = new TtlCache(1000);

async function isClientAllowedForPartner(clientId, partnerId) {
  const key = `${clientId}\u0000${partnerId}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;

  console.log("isClientAllowedForPartner ",clientId, partnerId)
  const result = await pool.query(
    `SELECT 1
       FROM public.aura_giftcard_stores_config
      WHERE client_id = $1 AND partner_id = $2 AND active = TRUE and is_complimentary = TRUE
      LIMIT 1`,
    [clientId, partnerId]
  );
  const allowed = result.rowCount > 0;
  cache.set(key, allowed, allowed ? allowTtlMs : denyTtlMs);   // DB errors throw before this, so they are never cached
  console.log("is allowed ",allowed)
  return allowed;
}

const isAllowed = async (req, res, next) => {
  const clientId = req.clientId || req.client_id;
  const partnerId = req.partner_id;

  if (!clientId || !partnerId) {
    return res.status(403).json({ status: "FORBIDDEN_PARTNER", message: "Forbidden" });
  }

  let allowed;
  try {
    allowed = await isClientAllowedForPartner(clientId, partnerId);
  } catch (dbErr) {
    console.error("partner check failed:", dbErr.message);
    return res.status(503).json({ status: "SYSTEM_ERROR", message: "Temporarily unavailable" });
  }

  if (!allowed) {
    logAudit({ status: "FORBIDDEN_PARTNER", clientId, partnerId, api_endpoint: req.fullUrl }); // no body
    return res.status(403).json({ status: "FORBIDDEN_PARTNER", message: "Forbidden" });
  }
  next();
};




// Helper function to query the database
async function queryDatabase(query, params = []) {
  const client = await pool.connect();
  try {
    const res = await client.query(query, params);
    return res.rows;
  } catch (err) {
    console.error("Database query error:", err);
    throw err; // Propagate error to be caught by calling function
  } finally {
    client.release();
  }
}


// ---------------------------------------------------------------------
// Gift Card Issuance Webhook — helpers
// ---------------------------------------------------------------------

/**
 * Validates the request against a shared consumer key/secret pair, sent as
 * headers "x-consumer-key" / "x-consumer-secret". Checks BOTH — a prior
 * version of this only checked the key, which meant any secret (or none)
 * would pass as long as the key matched.
 */
function validateConsumerCredentials(req) {
  const consumerKey = req.get("x-consumer-key");
  const consumerSecret = req.get("x-consumer-secret");

  const expectedKey = process.env.CONSUMER_KEY || "";
  const expectedSecret = process.env.CONSUMER_SECRET || "";

  if (!consumerKey || !consumerSecret || !expectedKey || !expectedSecret) {
    return false;
  }

  return safeEqual(consumerKey, expectedKey) && safeEqual(consumerSecret, expectedSecret);
}

/** Constant-time string comparison to avoid leaking timing info on secrets. */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Parses the webhook's DD-MM-YYYY date strings (e.g. "08-09-2026") into an
 * ISO date string ("2026-09-08") that Postgres can cast to timestamp.
 * Returns null for missing/invalid input (e.g. expiry_date on a
 * non-expiring card).
 */
function parseDDMMYYYY(dateStr) {
  if (!dateStr || typeof dateStr !== "string") return null;
  const parts = dateStr.split("-");
  if (parts.length !== 3) return null;
  const [dd, mm, yyyy] = parts;
  const iso = `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
  return isNaN(new Date(iso).getTime()) ? null : iso;
}

/**
 * Maps the gift-card-issuance webhook payload onto the gift_card_master row
 * shape. `external_id` holds the raw aura_member_id/referral value from the
 * payload — insertGiftCard() resolves this to an actual member_id via
 * aura_customer before inserting.
 *
 * NOTE: first_name/last_name aren't present on the confirmed sample payload
 * ({ order_id, gift_card_id, email, aura_member_id,
 * gift_card_amount, currency, issued, expiry_date }) — if the live webhook
 * doesn't send them either, these will just be null. Update the source
 * fields here once/if the real payload includes them.
 */
function mapPayloadToCard(payload) {
  return {
    wp_batch_id: payload.wp_batch_id != null ? String(payload.wp_batch_id) : null,  
    gift_card_source: "complementary",
    partner_id:payload.partner_id , // not present on this payload
    currency: payload.currency || "AUD",
    total_count: Number(payload.total_count),  
    per_card_amount: Number(payload.per_card_amount) || null,
  };
}
async function partnerExist(partnerId, cardId) {
  const rows = await queryDatabase(
    "SELECT 1 FROM public.aura_giftcard_stores_config WHERE partner_id = $1 LIMIT 1",
    [partnerId]
  );
  return rows.length > 0;
}

async function cardExistsByPartnerId(cardId,partnerId) {
  const rows = await queryDatabase(
    "SELECT 1 FROM public.gift_card_master WHERE card_id = $1 and issuing_partner=$2 LIMIT 1",
    [cardId,partnerId]
  );
  return rows.length > 0;
}



async function getWordpressDetails(partnerId) {
 
    const rows = await queryDatabase(
      `select * from aura_giftcard_stores_config
      where partner_id=$1
      and active=true
      limit 1`,
    [partnerId]
  );
  return  rows.length > 0 ? rows[0] : null;
  
}

const getPassId=async(partnerId,cardId)=>{
  const rows = await queryDatabase(
        `select * from aura_digital_wallet_giftcard_customer
        where partner_id=$1
        and card_id=$2
        limit 1`,
      [partnerId,cardId]
    );
    return  rows.length > 0 ? rows[0] : null;
}


function getToken(partnerId) {
  return getWalletToken(pool, partnerId);
}

async function getMemberId(referral_id) {
  if (!referral_id) return null;
  const rows = await queryDatabase(
    "SELECT member_id FROM aura_customer WHERE referral_id = $1 LIMIT 1",
    [referral_id]
  );
  return rows.length > 0 ? rows[0].member_id : null;
}

async function insertGiftCard(card) {
  // FIX: this must be awaited — without it, member_id was a pending Promise,
  // not the resolved value. Also fixed to read card.external_id (the field
  // mapPayloadToCard actually sets) instead of the non-existent
  // card.aura_external_id.
  const member_id = await getMemberId(card.external_id);
  if(member_id)
  {
    card.gift_card_source ='aura'
  }
  const rows = await queryDatabase(
    `INSERT INTO gift_card_master
      (source_order_id, card_id, external_id, email, gift_card_source,
       issuing_partner, currency, current_balance, status, expires_at, issued_at,
       first_name, last_name, member_id, opening_balance)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, COALESCE($11, CURRENT_TIMESTAMP),$12,$13,$14,$15)
     RETURNING id, source_order_id, card_id, external_id, email,
               gift_card_source, issuing_partner, currency, current_balance,
               status, expires_at, issued_at, first_name, last_name, member_id,
               created_at, opening_balance`,
    [
      card.source_order_id,
      card.card_id,
      card.external_id || null,
      card.email || null,
      card.gift_card_source,
      card.issuing_partner || null,
      card.currency,
      card.current_balance,
      card.status,
      card.expires_at || null,
      card.issued_at || null,
      card.first_name || null,
      card.last_name || null,
      member_id || null,
      card.current_balance // opening_balance
    ]
  );
  
  if(member_id)
  {
    // create digital pass
  }
  return rows[0];
}

/**
 * Structured audit log -> stdout -> CloudWatch. Swap/extend to also write
 * to a webhook_audit_log table if you need a queryable, long-retention trail.
 */
function logAudit(entry) {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    source: "giftcard-issuance-webhook",
    ...entry,
  }));
}

function buildPassPayload(cardRecord) {
  // FIX: cardRecord.aura_id / cardRecord.customer_email don't exist on the
  // row returned by insertGiftCard() — it returns `id` and `email`.
  return {
    gift_card_id: cardRecord.card_id,   
    external_id: cardRecord.member_id || null,
    member_code: cardRecord.external_id || null,
    email: cardRecord.email || null,
    first_name : cardRecord.first_name,
    last_name : cardRecord.last_name,
    gift_card_balance: cardRecord.current_balance,
    currency: cardRecord.currency,
    issued: cardRecord.issued_at
  
  };
}
function buildPassPayloadDummy(cardRecord) {
  // FIX: cardRecord.aura_id / cardRecord.customer_email don't exist on the
  // row returned by insertGiftCard() — it returns `id` and `email`.
  console.log(" cardRecord ==> ", cardRecord)
  let obj={
    "first_name": cardRecord.first_name,
    "last_name": cardRecord.last_name,
    // "email": cardRecord.email,
    // "phone": "",
    // "external_id": cardRecord.member_id || '',
    "member_code": cardRecord.card_id,
    "initial_balance":cardRecord.current_balance,
    "design_id":0,
    "spend_to_next_tier":0,
    "tier_progress":0,
    "cashback_balance": 0,
    "lifetime_cashback": 0,
    "lifetime_spend": 0,
    "pass_type":"gift_card", // important to create a gift card
    "reference":cardRecord.card_id // important to send unique identifier so we sending cardId
  
  }
 
  return obj;
}
/**
 * Pass Creation API (Simon's API) — STUB.
 * Structurally wired (axios call, headers, payload) but not yet pointed at a
 * confirmed endpoint/auth scheme. Fill in PASS_API_URL / PASS_API_KEY and the
 * auth header once the real spec is available.
 */


app.get("/", (req, res) => {
  res.json({ message: "Root route working" });
});

// Routes
app.get("/test", async (req, res) => {
  try {
    res.json("hello UAT");
  } catch (e) {
    let errorDetails = {
      message: e.message,
      name: e.name,
      stack: e.stack,
      api_endpoint: req.fullUrl,
    };
    console.log("INSIDE ERROR : ", errorDetails);

    res
      .status(500)
      .json({ message: "Internal Server Error", error: e.message });
  }
});
const insertWalletPass = async (record, wallet) => {
  console.log("wallet at insertWalletPass",wallet)
  await queryDatabase(
    `INSERT INTO aura_digital_wallet_giftcard_customer
       (member_id, partner_id, digital_wallet_id, pass_id, wallet_url, metadata, card_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT ( partner_id, card_id)
     DO NOTHING`,
    [
      record.member_id || null,
      record.issuing_partner,
      wallet.id,
      wallet.passId,
      wallet.walletUrl,
      JSON.stringify(wallet),
      record.card_id,
    ]
  );

  await queryDatabase(
    `UPDATE gift_card_master
        SET is_pass_created = 1,
            updated_at = NOW()
      WHERE member_id = $1
        AND issuing_partner = $2
        AND card_id = $3`,
    [
      record.member_id,
      record.issuing_partner,
      record.card_id,
    ]
  );
};


const toBool = (v) => {
  if (v === undefined || v === null) return null;          // omitted -> keep current / default true
  if (v === true || v === 1 || v === "1" || v === "true") return true;
  if (v === false || v === 0 || v === "0" || v === "false") return false;
  return undefined;                                         // invalid
};


// Gift card issuance webhook — WooCommerce -> Aura Core
app.post("/bulk-giftcard-request",[verifySignature,isAllowed], async (req, res) => {
  const rawBody = req.rawBody || "";

  try {
   
    logAudit({ status: "RECEIVED", api_endpoint: req.fullUrl, rawBody });

    // 3. Map payload -> gift_card_master row shape
    const payload = req.body;

    
    req.body.partner_id = req.partner_id

    const cardData = mapPayloadToCard(payload);

    if (!cardData.wp_batch_id) {
      logAudit({ status: "VALIDATION_ERROR", error: "Missing wp_batch_id", payload, api_endpoint: req.fullUrl });
      return res.status(400).json({ message: "wp_batch_id missing in payload" });
    }
   if (!cardData.partner_id) {
      logAudit({ status: "VALIDATION_ERROR", error: "Missing partner_id", payload, api_endpoint: req.fullUrl });
      return res.status(400).json({ message: "partner_id missing in payload" });
    }
    if (!Number.isInteger(cardData.total_count) || cardData.total_count < 1 || cardData.total_count > 500) {
      logAudit({ status: "VALIDATION_ERROR", error: "Invalid total_count", payload, api_endpoint: req.fullUrl });
      return res.status(400).json({ message: "total_count must be between 1 and 500" });
    }
    const batch = await createGiftCardBatch(cardData, pool);
    logAudit({ status: "BATCH ACCEPTED", batch_id: batch.batch_id });
    // Defaults to this same Lambda (single-function deployment).
    const target = process.env.ENV==='DEV'? 'BulkGiftCardService_uat' : 'BulkGiftCardService_prod'
    if (target) {
      try { await dispatchBatch(bulkLambda, target, batch.batch_id); }
      catch (error) {
        console.warn('Bulk batch dispatch failed', { batchId: batch.batch_id, code: error.code || error.name });
      }
    }

    return res.status(200).json({
      message: "Gift cards is being generated",
      batch_id: batch.batch_id    
    });
    

  } catch (e) {
    if (e instanceof BatchError) return res.status(e.status).json({ message: e.message });
    let errorDetails = {
      message: e.message,
      name: e.name,
      stack: e.stack,
      api_endpoint: req.fullUrl,
    };
    console.log("INSIDE ERROR : ", errorDetails);
    logAudit({ status: "UNHANDLED_ERROR", error: e.message, api_endpoint: req.fullUrl });

    res
      .status(500)
      .json({ message: "Internal Server Error", error: e.message });
  }
});



const validateRedemptionBody =(req,res,next)=>{
  try {
    
  
   const {
    partnerId,
    barcodeText,
    orderId, //actual trx id from impos/other provider "record_id" in aura table
    transactionRef, // ref id , 
    amount,
    authCode=null,
    venue=null,
    posId=null,
    withdrawalInstrument='',
    metadata=null,
    tipAmount=null,

  } = req.body;

    if (!partnerId) {
          return res.status(400).json({
              
              memberId: null,
              amountRedeemed:null,
              balance: null,
              transactionRef: null,
              orderId:orderId,              
              success: false,
              errorCode: "MISSING_PARTNER_ID",
              errorMessage: "Partner ID is required."
          });
        }

        if (!barcodeText) {
          return res.status(400).json({
              memberId: null,
              amountRedeemed:null,
              balance: null,
              transactionRef: null,
              orderId:orderId,              
              success: false,            
              errorCode: "CARD_NOT_FOUND", // actually member not found on 
              errorMessage: "Card is required"
          });
        }

        if(!orderId)
        {
           return res.status(400).json({
              
              memberId: null,
              amountRedeemed:null,
              balance: null,
              transactionRef: null,
              orderId:null,              
              success: false,
              errorCode: "MISSING_ORDER_ID",
              errorMessage: "Order ID is required."
          });
        }
      if (!transactionRef?.trim()) {
            return res.status(400).json({
                success: false,
                errorCode: "INVALID_TRANSACTION_REFERENCE",
                errorMessage: "Merchant redemption transaction reference is required."
            });
        }
        
      if(!amount)
        {
           return res.status(400).json({
              
              memberId: null,
              amountRedeemed:null,
              balance: null,
              transactionRef: null,
              orderId:orderId,              
              success: false,
              errorCode: "MISSING_AMOUNT",
              errorMessage: "Amount is required."
          });
        }
        next()
  } catch (e) {
    console.log(e)
      return res.status(500).json(SERVER_ERROR);
  }
}
const checkGiftCardNumber = async (client, cardNumber, partnerId, event_type = 'enquiry') => {
  // phase 1: gift_card_master
  const member = await client.query(
    `SELECT member_id, current_balance, currency, status, expires_at,
            issued_at, issuing_partner, external_id
       FROM gift_card_master
      WHERE issuing_partner = $1
        AND card_id = $2
        AND status = 'active'
      LIMIT 1`,
    [partnerId || null, cardNumber || null]
  );
 
  if (member.rows.length > 0) return member.rows[0];
 
  // phase 2: external barcode lookup (only if implemented)
  if (typeof callBarcodeLookupService === "function") {
    const barcodeLookup = await callBarcodeLookupService(cardNumber, partnerId);
    if (barcodeLookup) return barcodeLookup;
  }
 
  return null;
};

const lockBalance = async (client, memberId, partnerId, cardNumber) => {
  const sql = `
    SELECT member_id,
           issuing_partner,
           current_balance AS available_balance
      FROM gift_card_master
     WHERE member_id IS NOT DISTINCT FROM $1
       AND issuing_partner = $2
       AND lower(card_id) = $3
       FOR UPDATE
  `;
 
  const { rows } = await client.query(sql, [
    memberId,
    partnerId,
    cardNumber ? cardNumber.toLowerCase().trim() : null,
  ]);
 
  return rows.length ? rows[0] : null;
};
 

const isAlreadyRedeemed = async (
  client,
  partner_id,
  card_id,
  record_id // trx or order id from impos/other provider

) => {

  const sql = `
      SELECT 1
      FROM giftcard_events
      WHERE record_id = $1
        AND withdrawal_partner = $2
        AND card_id = $3
        AND lower(event_type) = 'redemption'
        AND lower(event_status) = 'success'
      LIMIT 1
  `;

  const { rows } = await client.query(sql, [
      record_id,
      partner_id, //withdrawal_partner
      card_id
  ]);

  return rows.length > 0;
};
/**
 * Validate redemption request.
 */
const validateBalance = async (
  client,
  {  
    amount,
    balance
  }
) => {

  const rules =  {}; // default to empty object if no rules

  //------------------------------------
  // Available Balance
  //------------------------------------
  if (Number(balance) < Number(amount)) {
    return {
      success: false,
      errorCode: "INSUFFICIENT_BALANCE",
      errorMessage: "Insufficient balance."
    };
  }

  const remaining = Number(balance) - Number(amount);

 
  return {
    success: true,
    remainingBalance: remaining
  };
};

/**
 * Update member-partner available balance.
 *
 * @param {PoolClient} client
 * @param {string} memberId
 * @param {string} partnerId
 * @param {number} availableBalance
 * @returns {Object|null}
 */
 
// ---------------------------------------------------------------------
// updateGiftCardWithdrawalBalance   <-- this is the one that crashes
// FIXES:
//  1. `card_id` was referenced but is not a parameter -> ReferenceError
//     (the route passed barcodeText as a 5th arg the function never accepted)
//  2. column `partner_id` doesn't exist on gift_card_master -> issuing_partner
//  3. $3 was used for BOTH the amount and card_id
//  4. RETURNING gave `current_balance`, but the route reads
//     `.available_balance` -> remainingBalance came back NaN/null
//  5. NULL member_id (guest cards) — same as lockBalance
//  6. `current_balance >= amount` guard so the balance can never go negative
// ---------------------------------------------------------------------
const updateGiftCardWithdrawalBalance = async (client, memberId, partnerId, amount, cardNumber) => {
  const sql = `
    UPDATE gift_card_master
       SET current_balance = current_balance - $4::numeric,
           updated_at = NOW()
     WHERE member_id IS NOT DISTINCT FROM $1
       AND issuing_partner = $2
       AND lower(card_id) = $3
       AND current_balance >= $4::numeric
    RETURNING member_id,
              issuing_partner,
              current_balance AS available_balance,
              updated_at
  `;
 
  const { rows } = await client.query(sql, [
    memberId,
    partnerId,
    cardNumber ? cardNumber.toLowerCase().trim() : null,
    amount,
  ]);  
  return rows.length ? rows[0] : null;
};
 

const isPassCreated = async (client, partnerId, cardNumber) => {
  const sql = `
    UPDATE gift_card_master
       SET is_pass_created = 1,
           updated_at = NOW()
     WHERE issuing_partner = $1
       AND LOWER(card_id) = LOWER($2)
     RETURNING
       member_id,
       issuing_partner,
       current_balance AS available_balance,
       updated_at;
  `;

  const rows = await queryDatabase(sql, [
    partnerId,
    cardNumber?.trim() || null
  ]);

  return rows.length > 0 || null;
};
// ---------------------------------------------------------------------
// insertWithdrawalEvent
// FIX: card_id was never inserted, but isAlreadyRedeemed() filters on
//      giftcard_events.card_id — so the duplicate check could never match
//      (or errored if the column is missing). Now inserted as $17.
// Placeholders/params otherwise verified 1:1.
// ---------------------------------------------------------------------
const insertWithdrawalEvent = async (
  client,
  {
    memberId,
    partnerId,
    orderId,
    barcodeText,
    merchantRedemptionTrxId,
    amount,
    withdrawalInstrument,
    venue,
    posId,
    requestPayload,
    responsePayload,
    postBalance,
    eventTimestamp,
    withdrawalType = 'aura',
    eventType = 'redemption',
    withdrawalGateWay,
  }
) => {
  const sql = `
    INSERT INTO giftcard_events
    (
      record_id,              -- $1
      merchant_ref_trxid,     -- $2
      member_id,              -- $3
      withdrawal_partner,     -- $4
      withdrawal_type,        -- $5
      withdrawal_instrument,  -- $6
      withdrawal_amount,      -- $7
      venue,                  -- $8
      pos_id,                 -- $9
      request_payload,        -- $10
      response_payload,       -- $11
      request_timestamp,      -- NOW()
      available_balance,      -- $12  (balance after this redemption)
      event_type,             -- $13
      event_status,           -- 'success'
      event_timestamp,        -- $14
      created_at,             -- NOW()
      withdrawal_gateway,     -- $15
      card_id                 -- $16
    )
    VALUES
    (
      $1, $2, $3, $4,
      COALESCE($5, 'aura'), $6, $7, $8, $9,
      $10, $11, NOW(),
      $12, $13, 'success', $14,
      NOW(), $15, $16
    )
    RETURNING id, aura_id, record_id, merchant_ref_trxid, member_id, available_balance
  `;
 
  const { rows } = await client.query(sql, [
    orderId,                  // $1  record_id
    merchantRedemptionTrxId,  // $2  merchant_ref_trxid
    memberId,                 // $3  member_id
    partnerId,                // $4  withdrawal_partner
    withdrawalType,           // $5  withdrawal_type
    withdrawalInstrument,     // $6  withdrawal_instrument
    amount,                   // $7  withdrawal_amount
    venue,                    // $8  venue
    posId,                    // $9  pos_id
    requestPayload,           // $10 request_payload (jsonb)
    responsePayload,          // $11 response_payload (jsonb)
    postBalance,              // $12 available_balance
    eventType,                // $13 event_type
    eventTimestamp,           // $14 event_timestamp
    withdrawalGateWay,        // $15 withdrawal_gateway
    barcodeText,               // $16 card_id
  ]);
 
  return rows[0];
};
 

async function triggerWalletUpdate(obj) {
  console.log("IN triggerWalletUpdate");
  try {
    const result = await lambda.invoke({
      FunctionName: 'digital_wallet_pass_update_at_redemption',
      InvocationType: 'Event', // async — only waits for AWS to accept the job, not for it to run
      Payload: JSON.stringify(obj)
    }).promise();

    console.log("Invoke StatusCode:", result.StatusCode); // should be 202
  } catch (e) {
    console.error('triggerWalletUpdate failed to enqueue:', e.code, e.message);
  }
  console.log("EXIT triggerWalletUpdate");
}



const callWoocommerceApi = async ({ url, consumerKey, gift_card_id, operation, amount, note }) => {
  try {

    const endpoint = `${url}/gift-card/adjust`;
    const body = {
      gift_card_id,
      operation,
      amount,
      note: note || "In-store purchase",
    };
    const headers = {
      "x-consumer-key": consumerKey,
      "Content-Type": "application/json",
    };

    console.log(headers,body)
    const response = await axios.post(endpoint, body, { headers })
    console.log(" calling WooCommerce API:",response.data);
    return response.data;
  } catch (error) {
    console.error("Error calling WooCommerce API:", error.response?.data || error.message);
   // throw error;
  }
};


   // Call and forget: returns as soon as AWS accepts the job. Never throws.
   const enqueuePostSync = async (job) => {
    try {
      await lambda.invoke({
        FunctionName: 'giftcard_post_sync_worker',
        InvocationType: 'Event',
        Payload: JSON.stringify(job),
      }).promise();
    } catch (e) {
      console.error('enqueuePostSync failed:', e.code, e.message);
    }
  };



async function generateBarcode(text) {
  const png = await bwipjs.toBuffer({
    bcid: 'code128',
    text,
    scale: 3,               // bar width multiplier
    height: 15,             // bar height in mm
    includetext: true,      // number under the bars
    textxalign: 'center',
    textsize: 12,
    paddingwidth: 10,
    paddingheight: 10,
    backgroundcolor: 'FFFFFF',
  });
  return png.toString('base64');
}

app.get('/barcode/:code', async (req, res) => {
  try {
    const code = req.params.code;
    res.json({
      code,
      format: 'CODE128',
      mimeType: 'image/png',
      filename: `barcode-${code}.png`,
      url: `${PUBLIC_BASE_URL}/barcode/${encodeURIComponent(code)}/image.png`,
      base64: await generateBarcode(code), // raw base64, no "data:" prefix
    });
  } catch (err) {
    res.status(400).json({ error: 'Invalid barcode value' });
  }
});

app.get('/barcode/:code/image.png', async (req, res) => {
  const code = req.params.code;

  if (!/^[\x20-\x7E]{1,80}$/.test(code)) {
    return res.status(400).json({ error: 'Invalid barcode value' });
  }

  try {
    const png = await bwipjs.toBuffer({
      bcid: 'code128',
      text: code,
      scale: 3,
      height: 15,
      includetext: true,
      textxalign: 'center',
      textsize: 12,
      paddingwidth: 10,
      paddingheight: 10,
      backgroundcolor: 'FFFFFF',
    });

    res.set({
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable', // same code = same image
    });
    res.send(png);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Barcode generation failed' });
  }
});


const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Checks the batch ID and that the batch belongs to this partner
async function loadBatch(req, res, next) {
  const { batchId } = req.params;
  if (!UUID.test(batchId)) return res.status(400).json({ message: 'Invalid batch ID' });
  if (!req.partner_id) return res.status(403).json({ message: 'Forbidden' });

  try {
    const [batch] = await queryDatabase(
      `SELECT batch_id, status, total_count, generated_count, failed_count, zip_s3_key
         FROM public.compl_gift_card_batch_master
        WHERE batch_id = $1 AND partner_id = $2`,
      [batchId, req.partner_id]
    );
    if (!batch) return res.status(404).json({ message: 'Batch not found' });
    req.batch = batch;
    next();
  } catch (error) {
    next(error);
  }
}

// A new URL is signed on every call, so this also handles expired links
async function sendDownloadUrl(res, key, filename, contentType) {
  const url = await getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: process.env.BULK_ASSET_BUCKET,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${filename}"`,
      ResponseContentType: contentType
    }),
    { expiresIn: DOWNLOAD_URL_SECONDS }
  );
  res.set('Cache-Control', 'no-store');
  res.json({
    url,
    expiresIn: DOWNLOAD_URL_SECONDS,
    expiresAt: new Date(Date.now() + DOWNLOAD_URL_SECONDS * 1000).toISOString()
  });
}

// 1. master.zip
app.get('/bulk-giftcard/:batchId/download', verifySignature, loadBatch, async (req, res, next) => {
  try {
    const { batch_id, zip_s3_key } = req.batch;
    if (!zip_s3_key) return res.status(409).json({ message: 'ZIP is not available for this batch' });
    await sendDownloadUrl(res, zip_s3_key, `giftcards-${batch_id}.zip`, 'application/zip');
  } catch (error) {
    next(error);
  }
});

// 2. One card PDF
app.get('/bulk-giftcard/:batchId/cards/:cardId/download', verifySignature, loadBatch, async (req, res, next) => {
  try {
    const [card] = await queryDatabase(
      `SELECT seq_no, status, pdf_s3_key
         FROM public.compl_gift_card_assets_master
        WHERE batch_id = $1 AND card_id = $2`,
      [req.batch.batch_id, req.params.cardId]
    );
    if (!card) return res.status(404).json({ message: 'Card not found' });
    if (card.status !== 'completed' || !card.pdf_s3_key) {
      return res.status(409).json({ message: 'PDF is not ready for this card' });
    }
    await sendDownloadUrl(res, card.pdf_s3_key, `card-${card.seq_no}.pdf`, 'application/pdf');
  } catch (error) {
    next(error);
  }
});


// GET /bulk-giftcard?page=1&limit=20&status=completed&wp_batch_id=TEST-004
app.get('/bulk-giftcard', verifySignature, async (req, res, next) => {
  try {
    if (!req.partner_id) return res.status(403).json({ message: 'Forbidden' });

    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const status = ['processing', 'completed', 'partially_completed', 'failed'].includes(req.query.status)
      ? req.query.status : null;
    const wpBatchId = req.query.batch_id ? String(req.query.batch_id).slice(0, 100) : null;

    const rows = await queryDatabase(
      `SELECT batch_id, wp_batch_id, status, total_count, generated_count, failed_count, currency,
              per_card_amount AS total_amount,
              round(per_card_amount / NULLIF(total_count, 0), 2) AS per_card_amount,
              zip_s3_key,
              created_at, completed_at,
              COUNT(*) OVER() AS total_rows
         FROM public.compl_gift_card_batch_master
        WHERE partner_id = $1
          AND ($2::text IS NULL OR status = $2)
          AND ($3::text IS NULL OR wp_batch_id = $3)
        ORDER BY created_at DESC
        LIMIT $4 OFFSET $5`,
      [req.partner_id, status, wpBatchId, limit, (page - 1) * limit]
    );

    const total = rows.length ? Number(rows[0].total_rows) : 0;
    const expiresAt = new Date(Date.now() + DOWNLOAD_URL_SECONDS * 1000).toISOString();

    const batches = await Promise.all(rows.map(async ({ total_rows, zip_s3_key, ...b }) => ({
      ...b,
      zip_ready: Boolean(zip_s3_key)     
    })));

    res.set('Cache-Control', 'no-store');
    res.json({
      page,
      limit,
      total,
      total_pages: Math.ceil(total / limit),
      batches
    });
  } catch (error) {
    next(error);
  }
});
// GET /bulk-giftcard/:batchId/cards?limit=50&after=0&status=completed
// GET /bulk-giftcard/:batchId/cards?page=1&limit=50&status=completed
app.get('/bulk-giftcard/:batchId/cards', verifySignature, loadBatch, async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const status = ['pending', 'issued', 'failed', 'completed'].includes(req.query.status)
      ? req.query.status : null;

    const [rows, [{ count }]] = await Promise.all([
      queryDatabase(
        `SELECT a.seq_no, a.card_id, a.status AS generation_status, a.wallet_url,
                a.pdf_s3_key, a.completed_at,
                g.status AS card_status, g.current_balance, g.opening_balance,
                g.currency, g.issued_at, g.expires_at
           FROM public.compl_gift_card_assets_master a
           LEFT JOIN public.gift_card_master g
                  ON g.card_id = a.card_id AND g.source_order_id = a.batch_id::text
          WHERE a.batch_id = $1 AND ($2::text IS NULL OR a.status = $2)
          ORDER BY a.seq_no
          LIMIT $3 OFFSET $4`,
        [req.batch.batch_id, status, limit, (page - 1) * limit]
      ),
      queryDatabase(
        `SELECT COUNT(*)::int AS count
           FROM public.compl_gift_card_assets_master a
          WHERE a.batch_id = $1 AND ($2::text IS NULL OR a.status = $2)`,
        [req.batch.batch_id, status]
      )
    ]);

    const cards = rows.map(c => ({
      seq_no: c.seq_no,
      card_id: c.card_id,
      generation_status: c.generation_status,   // pending / issued / failed / completed
      card_status: c.card_status,                // gift_card_master: inactive / active
      opening_balance: c.opening_balance,
      current_balance: c.current_balance,
      currency: c.currency,
      issued_at: c.issued_at,
      expires_at: c.expires_at,
      wallet_url: c.wallet_url || null,
      completed_at: c.completed_at,
      pdf_ready: c.generation_status === 'completed' && c.pdf_s3_key ? true : null
    }));

    const { zip_s3_key, ...batch } = req.batch;
    res.set('Cache-Control', 'no-store');
    res.json({
      page,
      limit,
      total: count,
      total_pages: Math.ceil(count / limit),
      batch,
      cards
    });
  } catch (error) {
    next(error);
  }
});


// POST /bulk-giftcard/:batchId/cards/:cardId/retry
// Optional body: { "regenerate_pdf": true }
app.post('/bulk-giftcard/:batchId/cards/:cardId/retry', verifySignature, loadBatch, async (req, res, next) => {
  try {
    const batchId = req.batch.batch_id;
    const cardId = String(req.params.cardId).slice(0, 255);
    const regeneratePdf = req.body?.regenerate_pdf === true;

    const [card] = await queryDatabase(
      `SELECT asset_id, status, last_error, retry_count
         FROM public.compl_gift_card_assets_master
        WHERE batch_id = $1 AND card_id = $2`,
      [batchId, cardId]
    );
    if (!card) return res.status(404).json({ message: 'Card not found' });
    if (card.status !== 'failed') {
      return res.status(409).json({
        message: `Only failed cards can be retried. This card is ${card.status}.`
      });
    }

    // Reset the card and reopen its batch in one statement
    const [result] = await queryDatabase(
      `WITH c AS (
         UPDATE public.compl_gift_card_assets_master
            SET retry_count = 0, retry_due_at = now(), last_error = NULL, updated_at = now(),
                pdf_s3_key = CASE WHEN $3 THEN NULL ELSE pdf_s3_key END
          WHERE batch_id = $1 AND asset_id = $2 AND status = 'failed'
          RETURNING asset_id
       )
       UPDATE public.compl_gift_card_batch_master
          SET status = 'processing', archive_due_at = now(), completed_at = NULL,
              webhook_sent_at = NULL, webhook_attempts = 0, webhook_due_at = now(),
              updated_at = now()
        WHERE batch_id = $1 AND EXISTS (SELECT 1 FROM c)
        RETURNING batch_id`,
      [batchId, card.asset_id, regeneratePdf]
    );
    if (!result) return res.status(409).json({ message: 'Card changed state, please try again' });

    logAudit({ status: 'CARD_RETRY_REQUESTED', batchId, assetId: card.asset_id, partnerId: req.partner_id });

    // Start the worker now. If this fails, the periodic sweep still picks the card up.
    const target = process.env.BULK_PROCESSING_FUNCTION || process.env.AWS_LAMBDA_FUNCTION_NAME;
    if (target) {
      try { await dispatchBatch(bulkLambda, target, batchId); }
      catch (error) {
        console.warn('Retry dispatch failed', { batchId, code: error.code || error.name });
      }
    }

    res.status(202).json({
      message: 'Card retry queued',
      batch_id: batchId,
      card_id: cardId,
      previous_error: card.last_error,
      regenerate_pdf: regeneratePdf
    });
  } catch (error) {
    next(error);
  }
});

  app.post("/bulk-giftcard/update-complimentary-config", [verifySignature], async (req, res) => {
    const clientId = req.clientId || req.client_id;

    const {
      partner_id,
      complimentary_logo_url,
      is_complimentary,
      complimentary_store_name,
      complimentary_pdf_title,
      complimentary_pdf_sub_title,
      complimentary_pdf_store_url
    } = req.body || {};

    const bad = (errorCode, errorMessage) =>
      res.status(400).json({
        success: false,
        errorCode,
        message: errorMessage,
      });

    if (!clientId) {
      return res.status(401).json({
        success: false,
        errorCode: "UNAUTHORIZED",
        message: "Unauthorized",
      });
    }

    if (!partner_id || String(partner_id).trim() === "") {
      return bad("MISSING_PARTNER_ID", "partner_id is required");
    }

    let isActive;
    if (
      is_complimentary === true ||
      is_complimentary === "true" ||
      is_complimentary === 1 ||
      is_complimentary === "1"
    ) {
      isActive = true;
    } else if (
      is_complimentary === false ||
      is_complimentary === "false" ||
      is_complimentary === 0 ||
      is_complimentary === "0"
    ) {
      isActive = false;
    } else {
      return bad(
        "INVALID_ACTIVE",
        "is_complimentary must be true/false or 1/0"
      );
    }

    try {
      const result = await pool.query(
        `
        UPDATE public.aura_giftcard_stores_config
        SET
            complimentary_logo_url = COALESCE($3, complimentary_logo_url),
            is_complimentary = $4,
            complimentary_store_name = COALESCE($5, complimentary_store_name),
            complimentary_pdf_title = COALESCE($6, complimentary_pdf_title),
            complimentary_pdf_sub_title = COALESCE($7, complimentary_pdf_sub_title),
            complimentary_pdf_store_url = COALESCE($8, complimentary_pdf_store_url),
            complimentary_started_at = CASE
                WHEN $4 = true AND complimentary_started_at IS NULL THEN NOW()
                ELSE complimentary_started_at
            END,
            updated_at = NOW()
        WHERE client_id = $1
          AND partner_id = $2
        RETURNING *;
        `,
        [
          clientId,
          partner_id,
          complimentary_logo_url,
          isActive,
          complimentary_store_name,
          complimentary_pdf_title,
          complimentary_pdf_sub_title,
          complimentary_pdf_store_url
        ]
      );

      if (result.rowCount === 0) {
        return res.status(404).json({
          success: false,
          errorCode: "NOT_FOUND",
          message: "Partner configuration not found",
        });
      }

      return res.status(200).json({
        success: true,
        message: "Configuration updated successfully",
        data: result.rows[0],
      });
    } catch (e) {
      console.error("update-complimentary-config failed:", e);

      return res.status(500).json({
        success: false,
        errorCode: "SYSTEM_ERROR",
        message: "Internal server error",
      });
    }
  });

app.use((req, res, next) => {
  console.log("Express saw path:", req.path);
  res.status(404).json({
    message: "API not found",
    statusCode: 404,
  });
});
// General Error Handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({
    message: "Something went wrong!",
    statusCode: 500,
  });
});

// Serverless handler
//const handler = serverless(app);
const handler = serverless(app, { binary: ['image/png'] });

// Start server locally if not in AWS Lambda environment
// Listen only when run locally, never inside Lambda.
if (!process.env.AWS_LAMBDA_FUNCTION_NAME) {
  app.listen(3000, () => {
    console.log("Server listening on port 3000!");
  });
}





exports.handler = async (event, context) => {
  context.callbackWaitsForEmptyEventLoop = false;
  if (!event.requestContext && typeof event.bulkGiftCardBatchId === 'string'
      && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(event.bulkGiftCardBatchId)) {
    const chunk = event.bulkGiftCardChunkNo;
    if (chunk !== undefined && (!Number.isInteger(chunk) || chunk < 1 || chunk > 25)) {
      throw new Error('Invalid bulk gift card chunk number');
    }
    return runBulkSweep(pool, context, getToken, event.bulkGiftCardBatchId, chunk);
  }
  if (!event.requestContext && event.bulkGiftCardFinalize === true) {
    return runBulkSweep(pool, context, getToken, null, null, true);
  }
   if (!event.requestContext && event.bulkGiftCardSweep === true) 
    {
      console.log("bulkGiftCardSweep here")
      return runBulkSweep(pool, context, getToken);
    }
    if (!event.requestContext && event.bulkGiftCardFailedOnly === true) {
      console.log('bulkGiftCardFailedOnly here');
      return runFailedOnly(pool, context, getToken);
    }
  console.log("=== Incoming Event ===");
  // Headers and body are not logged: they carry credentials and signatures.
  console.log(event.requestContext?.http?.method || event.httpMethod, event.rawPath || event.path);

  app.request.context = context;

  // API Gateway HTTP APIs (payload format 2.0) include the deployment stage
  // in rawPath — e.g. stage "v1" makes a request to /test arrive as
  // "/v1/test". Strip it so Express routes (defined without the prefix)
  // still match regardless of which stage this is deployed behind.
  const stage = event.requestContext && event.requestContext.stage;
  if (stage && stage !== "$default" && event.rawPath && event.rawPath.startsWith(`/${stage}`)) {
    event.rawPath = event.rawPath.slice(`/${stage}`.length) || "/";
    if (event.requestContext.http) {
      event.requestContext.http.path = event.rawPath;
    }
  }

  return handler(event, context);
};