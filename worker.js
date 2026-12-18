// Entry point for background work: picks pending cards and runs them.
//   card.js      creates one card
//   walletApi.js wallet pass API
//   pdfS3.js     PDF, S3, ZIP
//   finish.js    batch status and WordPress callback

const { S3Client } = require('@aws-sdk/client-s3');
const { LambdaClient } = require('@aws-sdk/client-lambda');
const { NodeHttpHandler } = require('@smithy/node-http-handler');

const s3 = new S3Client({
  region: process.env.AURA_AWS_REGION,
  maxAttempts: 2,
  requestHandler: new NodeHttpHandler({
    connectionTimeout: 5000,
    requestTimeout: 10000
  })
});

const lambda = new LambdaClient({
  region: process.env.AURA_AWS_REGION
});



const { ATTEMPTS, reserveBatch, dispatchBatch,getWalletToken } = require('./util');
const { generation } = require('./card');
const { generateWallet, withWalletSlot } = require('./walletApi');
const {  storePdf, archiveBatch,clearBatchLogoCache } = require('./pdfS3');
const { sendWebhook, finalizeReady, ARCHIVE_MIN_MS } = require('./finish');

const CARD_MIN_MS = 95000;       // do not start a card with less time than this
const batchTable = 'public.compl_gift_card_batch_master';
const assetTable = 'public.compl_gift_card_assets_master';

async function scan(pool, context, adapters, batchId = null, chunkNo = null) {
  const { rows: reservations } = await pool.query(`
    SELECT batch_id FROM ${batchTable} WHERE $2::smallint IS NULL AND status='processing' AND assets_reserved_at IS NULL
      AND reservation_due_at <= now() AND ($1::uuid IS NULL OR batch_id=$1)
    ORDER BY reservation_due_at, created_at LIMIT 25`, [batchId, chunkNo]);
    console.log('[sweep] start', { batchId, reservationsDue: reservations.length, remainingMs: context.getRemainingTimeInMillis() });
  for (const { batch_id } of reservations) {
    if (context.getRemainingTimeInMillis() < 45000) return;
    try { await reserveBatch(pool, batch_id); }
    catch (error) {
      await pool.query(`
        UPDATE ${batchTable} SET reservation_attempts=reservation_attempts+1, reservation_error=$2,
          reservation_due_at=now()+make_interval(secs => 60 * power(2, least(reservation_attempts, 6))),
          updated_at=now() WHERE batch_id=$1 AND assets_reserved_at IS NULL`,
      [batch_id, error.code || error.name]);
      console.error(error)
      console.warn('Bulk reservation failed', { batchId: batch_id, code: error.code || error.name });
    }
  }

  if (!batchId) await finalizeReady(pool, context, adapters, batchId);

  const { rows: cards } = await pool.query(`
    SELECT a.asset_id FROM ${assetTable} a JOIN ${batchTable} b USING(batch_id)
    WHERE b.status='processing' AND b.assets_reserved_at IS NOT NULL
      AND a.status IN ('pending','issued','failed') AND a.retry_count < $1 AND a.retry_due_at <= now()
      AND ($2::uuid IS NULL OR a.batch_id=$2)
      AND ($4::smallint IS NULL OR a.chunk_no=$4)
    ORDER BY a.updated_at, a.batch_id, a.seq_no LIMIT $3`, [ATTEMPTS, batchId, 500, chunkNo]);
    console.log('[sweep] cards due:', cards.length);
  let worked = 0;
  for (const { asset_id } of cards) {
    if (context.getRemainingTimeInMillis() < CARD_MIN_MS) break;
    try { if (await generation(pool, asset_id, adapters)) worked++; }
    catch (error) {   // e.g. database unavailable: the claim expires and the card is retried
      console.error(error)
      console.warn('Bulk card interrupted', { assetId: asset_id, code: error.code || error.name });
    }
  }
  if (batchId) await finalizeReady(pool, context, adapters, batchId);
  await continueIfNeeded(pool, context, adapters, batchId, worked);
  console.log('[sweep] done', { worked });
}

// Hands remaining work to a fresh invocation instead of running into the timeout.
async function continueIfNeeded(pool, context, adapters, batchId, worked) {
  if (!adapters.continue) return;
  const outOfTime = context.getRemainingTimeInMillis() < ARCHIVE_MIN_MS;
  if (!worked && !outOfTime) return;   // no progress possible now: the sweep will return
  const { rows } = await pool.query(`
    SELECT b.batch_id FROM ${batchTable} b
    WHERE b.status='processing' AND b.assets_reserved_at IS NOT NULL AND ($1::uuid IS NULL OR b.batch_id=$1)
      AND (EXISTS (SELECT 1 FROM ${assetTable} a WHERE a.batch_id=b.batch_id AND a.status <> 'completed'
             AND a.retry_count < $2 AND a.retry_due_at <= now())
        OR (b.archive_due_at <= now() AND NOT EXISTS (SELECT 1 FROM ${assetTable} a WHERE a.batch_id=b.batch_id
             AND a.status <> 'completed' AND NOT (a.status='failed' AND a.retry_count >= $2))))
    LIMIT 10`, [batchId, ATTEMPTS]);
  for (const row of rows) await adapters.continue(row.batch_id);
}

function runBulkSweep(pool, context, getToken, batchId, chunkNo, finalizeOnly = false) {
  const bucket = process.env.BULK_ASSET_BUCKET;
  if (!bucket || process.env.BULK_WALLET_IDEMPOTENT !== 'true') throw new Error('Bulk worker prerequisites are incomplete');
  const s3 = new S3Client({
    region: process.env.AURA_AWS_REGION,
    maxAttempts: 1,
    requestHandler: new NodeHttpHandler({
      connectionTimeout: 7000,
      requestTimeout: 10000
    })
  });
  const adapters = {
    wallet: (card, client) => withWalletSlot(client, () => generateWallet(card, getToken)),
    store: (batch, card, walletUrl) => storePdf(batch, card, { walletUrl: walletUrl || card.wallet_url }, s3, bucket),
    archive: (batch, cards) => archiveBatch(batch, cards, s3, bucket),
    send: sendWebhook,
    continue: id => dispatchBatch(new LambdaClient({ region: process.env.AURA_AWS_REGION }), context.functionName, id)
      .catch(error => console.warn('Bulk continuation failed', { batchId: id, code: error.code || error.name }))
  };


  // if (finalizeOnly) return finalizeReady(pool, context, adapters, null);
  // return scan(pool, context, adapters, batchId, chunkNo);
  try {
    if (finalizeOnly) {
      return finalizeReady(pool, context, adapters, null);
    }

    return scan(pool, context, adapters, batchId, chunkNo);

  } finally {
    // Clear cached logos after processing
    clearBatchLogoCache(batchId);
    console.log('Logo cache cleared', { batchId });
  }
}

module.exports = { runBulkSweep, scan,  archiveBatch };
