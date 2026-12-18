const { S3Client } = require('@aws-sdk/client-s3');
const { NodeHttpHandler } = require('@smithy/node-http-handler');
const { ATTEMPTS } = require('./util');
const { generation } = require('./card');
const { generateWallet, withWalletSlot } = require('./walletApi');
const { storePdf, archiveBatch } = require('./pdfS3');
const { sendWebhook, finalizeReady } = require('./finish');

const CARD_MIN_MS = 95000;   // same rule as scan: don't start a card with less time left
const batchTable = 'public.compl_gift_card_batch_master';
const assetTable = 'public.compl_gift_card_assets_master';

// Retries failed cards of ANY batch, including batches already marked failed / partially_completed.
// Does not reserve new batches or touch pending/issued cards.
async function runFailedOnly(pool, context, getToken) {
  const bucket = process.env.BULK_ASSET_BUCKET;
  if (!bucket || process.env.BULK_WALLET_IDEMPOTENT !== 'true') throw new Error('Bulk worker prerequisites are incomplete');

  const s3 = new S3Client({
    region: process.env.AURA_AWS_REGION,
    maxAttempts: 1,
    requestHandler: new NodeHttpHandler({ connectionTimeout: 7000, requestTimeout: 10000 })
  });

  const adapters = {
    wallet: (card, client) => withWalletSlot(client, () => generateWallet(card, getToken)),
    store: (batch, card, walletUrl) => storePdf(batch, card, { walletUrl: walletUrl || card.wallet_url }, s3, bucket),
    archive: (batch, cards) => archiveBatch(batch, cards, s3, bucket),
    send: sendWebhook
  };

  // 1. Failed cards of failed / partially_completed batches: fresh start, and the batch goes back to
  //    'processing' (generation() only claims cards of processing batches, and finalize needs it to rebuild the ZIP).
  await pool.query(`
    WITH c AS (
      UPDATE ${assetTable} a
         SET retry_count = 0, retry_due_at = now(), last_error = NULL, updated_at = now()
        FROM ${batchTable} b
       WHERE b.batch_id = a.batch_id
         AND b.status IN ('failed', 'partially_completed')
         AND a.status = 'failed'
      RETURNING a.batch_id
    )
    UPDATE ${batchTable}
       SET status = 'processing', archive_due_at = now(), completed_at = NULL,
           webhook_sent_at = NULL, webhook_attempts = 0, webhook_due_at = now(), updated_at = now()
     WHERE batch_id IN (SELECT batch_id FROM c)`);

  // 2. Failed cards that are due
  const { rows: cards } = await pool.query(`
    SELECT a.asset_id FROM ${assetTable} a JOIN ${batchTable} b USING(batch_id)
    WHERE b.status = 'processing' AND b.assets_reserved_at IS NOT NULL
      AND a.status = 'failed' AND a.retry_count < $1 AND a.retry_due_at <= now()
    ORDER BY a.updated_at, a.batch_id, a.seq_no LIMIT 500`, [ATTEMPTS]);

  console.log('[failed-only] cards due:', cards.length);

  let worked = 0;
  for (const { asset_id } of cards) {
    if (context.getRemainingTimeInMillis() < CARD_MIN_MS) break;
    try { if (await generation(pool, asset_id, adapters)) worked++; }
    catch (error) {
      console.error(error);
      console.warn('Failed-only card interrupted', { assetId: asset_id, code: error.code || error.name });
    }
  }

  // 3. So a batch whose last failed card just succeeded gets its ZIP and webhook
  await finalizeReady(pool, context, adapters, null);
  console.log('[failed-only] done', { worked });
}

module.exports = { runFailedOnly };