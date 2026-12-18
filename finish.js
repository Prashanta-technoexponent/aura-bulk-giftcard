// After the cards: ZIP, batch status and the WordPress callback.
const { createHash, createHmac } = require('node:crypto');
const axios = require('axios');
const { ATTEMPTS } = require('./util');

const EVENTS = 12;
const FINAL = ['completed', 'partially_completed', 'failed'];
const ARCHIVE_MIN_MS = 270000;   // do not start a ZIP with less time than this
const batchTable = 'public.compl_gift_card_batch_master';
const assetTable = 'public.compl_gift_card_assets_master';

async function finalize(pool, batchId, archive) {
  // Claim for longer than a Lambda can live, then work without a transaction.
  const { rows: [batch] } = await pool.query(`
    UPDATE ${batchTable} SET archive_due_at=now()+interval '16 minutes'
    WHERE batch_id=$1 AND status='processing' AND assets_reserved_at IS NOT NULL AND archive_due_at <= now()
    RETURNING *`, [batchId]);
  if (!batch) return;
  const { rows } = await pool.query(`
    SELECT seq_no, status, retry_count, pdf_s3_key FROM ${assetTable} WHERE batch_id=$1 ORDER BY seq_no`, [batchId]);
  const completed = rows.filter(card => card.status === 'completed');
  const failing = rows.filter(card => card.status === 'failed' && card.retry_count >= ATTEMPTS);
  if (completed.length + failing.length !== batch.total_count) {
    await pool.query(`UPDATE ${batchTable} SET archive_due_at=now() WHERE batch_id=$1`, [batchId]);
    return;
  }
  const status = completed.length === 0 ? 'failed' : failing.length ? 'partially_completed' : 'completed';
  let zip = null;
  try { if (completed.length) zip = await archive(batch, completed); }
  catch(error) {
    console.error('Bulk archive failed', error);
    await pool.query(`
      UPDATE ${batchTable} SET archive_failures=archive_failures+1, updated_at=now(),
        archive_due_at=now()+make_interval(secs => 60 * power(2, least(archive_failures, 6))) WHERE batch_id=$1`, [batchId]);
    console.warn('Bulk archive failed', { batchId });
    return;
  }
  await pool.query(`
    UPDATE ${batchTable} SET status=$2, zip_s3_key=$3, generated_count=$4, failed_count=$5,
      completed_at=now(), updated_at=now(), webhook_due_at=now() WHERE batch_id=$1 AND status='processing'`,
  [batchId, status, zip, completed.length, failing.length]);
}

async function sendWebhookOld(batch) {
  const url = new URL(process.env.BULK_WORDPRESS_WEBHOOK_URL || 'https://ddi82s7nqa.execute-api.ap-southeast-2.amazonaws.com/v1/test-webhook');
  const keyId = process.env.BULK_WORDPRESS_WEBHOOK_KEY_ID || 'test-key';
  const secret = process.env.BULK_WORDPRESS_WEBHOOK_SECRET || 'test-secret';
  if (url.protocol !== 'https:' || url.search || url.hash || url.username || url.password || !keyId || !secret) {
    throw new Error('Invalid WordPress webhook configuration');
  }
  const body = JSON.stringify({
    event_id: 'bulk-completed:' + batch.batch_id, batch_id: batch.batch_id, wp_batch_id: batch.wp_batch_id,
    partner_id: batch.partner_id, status: batch.status, zip_ref: batch.zip_s3_key ? batch.batch_id : null,
    counts: { requested: batch.total_count, completed: batch.generated_count, failed: batch.failed_count }
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const hash = createHash('sha256').update(body).digest('hex');
  const signature = createHmac('sha256', secret)
    .update(['v1', keyId, timestamp, 'POST', url.pathname, hash].join('\n')).digest('hex');
    console.log('Sending WordPress callback', { batchId: batch.batch_id, status: batch.status, zipRef: batch.zip_s3_key, counts: { requested: batch.total_count, completed: batch.generated_count, failed: batch.failed_count } });
  const response = await axios.post(url.href, body, {
    headers: { 'Content-Type': 'application/json', 'X-Aura-Key-Id': keyId,
      'X-Aura-Timestamp': timestamp, 'X-Aura-Signature': signature },
    validateStatus: () => true, maxRedirects: 0, timeout: 10000
  });
  return response.status;
}


async function sendWebhook(batch) {
  const webhookUrl = process.env.BULK_WORDPRESS_WEBHOOK_URL;
  const secret = process.env.AURA_GC_WEBHOOK_SECRET;
  if (!webhookUrl || !secret) {
    throw new Error('Missing WordPress webhook configuration');
  }

  const url = new URL(webhookUrl);
  if (url.protocol !== 'https:' || url.hash || url.username || url.password) {
    throw new Error('Invalid WordPress webhook configuration');
  }
  if (!batch.wp_batch_id) {
    throw new Error('Missing wp_batch_id');
  }

  // Serialize once: the exact string that is hashed must be the one sent
  const body = JSON.stringify({
    wp_batch_id: batch.wp_batch_id,
    partner_id: batch.partner_id,
    completed: true,
    total_count: Number(batch.total_count),
    generated_count: Number(batch.generated_count),
    failed_count: Number(batch.failed_count),
    completed_at: new Date(batch.completed_at || Date.now())
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z')
  });

  const timestamp = String(Math.floor(Date.now() / 1000));
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex');
  const signature = createHmac('sha256', secret)
    .update(['POST', url.pathname + url.search, timestamp, bodyHash].join('\n'), 'utf8')
    .digest('hex');

  console.log('Sending WordPress callback', body);
  console.log("signature ",signature)
  console.log("WORDPRESS WEBHOOK",webhookUrl)
  const response = await axios.post(url.href, body, {
    headers: {
      'Content-Type': 'application/json',
      'x-aura-timestamp': timestamp,
      'x-aura-signature': signature
    },
    validateStatus: () => true,
    maxRedirects: 0,
    timeout: 12000
  });

  return response.status;
}

async function notify(pool, batchId, send) {
    const { rows: [batch] } = await pool.query(`
      UPDATE ${batchTable} SET webhook_due_at=now()+interval '2 minutes'
      WHERE batch_id=$1 AND status=ANY($2::text[]) AND webhook_sent_at IS NULL
        AND webhook_attempts < $3 AND webhook_due_at <= now() RETURNING *`, [batchId, FINAL, EVENTS]);
    if (!batch) return;
    let status;
    try { status = await send(batch); } catch {}
    if (status >= 200 && status < 300) {
      await pool.query(`UPDATE ${batchTable} SET webhook_sent_at=now(), updated_at=now() WHERE batch_id=$1`, [batchId]);
      return;
    }
    const retry = !status || status === 408 || status === 429 || status >= 500;
    await pool.query(`
      UPDATE ${batchTable} SET webhook_attempts=CASE WHEN $2 THEN webhook_attempts+1 ELSE $3 END,
        webhook_due_at=now()+make_interval(secs => 60 * power(2, least(webhook_attempts, 6))),
        updated_at=now() WHERE batch_id=$1`, [batchId, retry, EVENTS]);
    console.warn('Bulk WordPress callback failed', { batchId, status });
}

async function finalizeReady(pool, context, adapters, batchId) {
  const { rows: ready } = await pool.query(`
    SELECT b.batch_id, b.status FROM ${batchTable} b
    WHERE ($4::uuid IS NULL OR b.batch_id=$4) AND ((b.status='processing' AND b.assets_reserved_at IS NOT NULL AND b.archive_due_at <= now()
      AND NOT EXISTS (SELECT 1 FROM ${assetTable} a WHERE a.batch_id=b.batch_id
        AND a.status <> 'completed' AND NOT (a.status='failed' AND a.retry_count >= $1)))
      OR (b.status=ANY($2::text[]) AND b.webhook_sent_at IS NULL AND b.webhook_attempts < $3 AND b.webhook_due_at <= now()))
    ORDER BY b.updated_at LIMIT 10`, [ATTEMPTS, FINAL, EVENTS, batchId]);
  for (const batch of ready) {
    if (batch.status === 'processing') {
      if (context.getRemainingTimeInMillis() < ARCHIVE_MIN_MS) continue;
      await finalize(pool, batch.batch_id, adapters.archive);
    }
    if (context.getRemainingTimeInMillis() >= 20000) await notify(pool, batch.batch_id, adapters.send);
  }
}

module.exports = { sendWebhook, finalizeReady, ARCHIVE_MIN_MS };
