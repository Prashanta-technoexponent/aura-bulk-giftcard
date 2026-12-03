const { randomBytes } = require('node:crypto');
const { InvokeCommand } = require('@aws-sdk/client-lambda');

const ATTEMPTS = 3;

class BatchError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function denomination(count, value) {
  const amount = /^(\d{1,16})(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!/^[1-9]\d{0,2}$/.test(String(count)) || Number(count) > 500 || !amount) {
    throw new BatchError(400, 'Invalid batch count or total value');
  }
  const cents = BigInt(amount[1]) * 100n + BigInt((amount[2] || '').padEnd(2, '0'));
  if (!cents || cents % BigInt(count)) throw new BatchError(400, 'Batch total must divide evenly into positive card values');
  const each = cents / BigInt(count);
  return (each / 100n) + '.' + String(each % 100n).padStart(2, '0');
}

// Exact money maths in cents: per-card amount x count.
function batchTotal(count, perCard) {
  const amount = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(String(perCard));
  if (!/^[1-9]\d{0,2}$/.test(String(count)) || Number(count) > 500 || !amount) {
    throw new BatchError(400, 'Invalid batch count or card value');
  }
  const cents = (BigInt(amount[1]) * 100n + BigInt((amount[2] || '').padEnd(2, '0'))) * BigInt(count);
  if (!cents) throw new BatchError(400, 'Card value must be positive');
  return (cents / 100n) + '.' + String(cents % 100n).padStart(2, '0');
}

async function createGiftCardBatch(payload, pool) {
  const { partner_id, wp_batch_id, total_count, per_card_amount, currency = 'AUD' } = payload;
  const total = batchTotal(total_count, per_card_amount);
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)
      || String(wp_batch_id).length > 100 || String(partner_id).length > 255) {
    throw new BatchError(400, 'Invalid batch identifiers or currency');
  }
  const values = [String(wp_batch_id), partner_id, total_count, total, Math.ceil(total_count / 20), currency];
  const inserted = await pool.query(`
    INSERT INTO public.compl_gift_card_batch_master
      (wp_batch_id, partner_id, total_count, per_card_amount, total_chunks, currency)
    VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (partner_id, wp_batch_id) DO NOTHING RETURNING batch_id`, values);
  if (inserted.rows.length) return inserted.rows[0];
  const { rows: [prior] } = await pool.query(`
    SELECT batch_id, total_count, per_card_amount, currency FROM public.compl_gift_card_batch_master
    WHERE partner_id=$1 AND wp_batch_id=$2`, [partner_id, wp_batch_id]);
  if (!prior || Number(prior.total_count) !== Number(total_count) || prior.currency !== currency
      || Number(prior.per_card_amount) !== Number(total)) {
    throw new BatchError(409, 'Batch reference already used for different card details');
  }
  return prior;
}

async function transaction(pool, action) {
  const client = await pool.connect();
  let broken;
  try {
    await client.query('BEGIN');
    const result = await action(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) { broken = rollbackError; }
    throw error;
  } finally {
    client.release(broken);
  }
}


function generateCardId(prefix = 'TEST') {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

  const randomString = (length) =>
    Array.from(randomBytes(length), b => chars[b % chars.length]).join('');

  return `${prefix}-${[
    randomString(4),
    randomString(4),
    randomString(5),
    randomString(4)
  ].join('-')}`;
}


async function reserveBatch(pool, batchId) {
  return transaction(pool, async client => {
    const { rows: [batch] } = await client.query(`
      SELECT * FROM public.compl_gift_card_batch_master
      WHERE batch_id=$1 AND status='processing' AND assets_reserved_at IS NULL
        AND reservation_due_at <= now() FOR UPDATE SKIP LOCKED`, [batchId]);
    if (!batch) return;
    const amount = denomination(batch.total_count, batch.per_card_amount);
   const cards = Array.from({ length: batch.total_count }, (_, index) => ({
      seq_no: index + 1,
      card_id: generateCardId('TEST')   
    }));
    const input = JSON.stringify(cards);
    await client.query(`
      INSERT INTO public.compl_gift_card_assets_master (batch_id, seq_no, card_id, denomination)
      SELECT $1, seq_no, card_id, $2 FROM jsonb_to_recordset($3::jsonb) AS card(seq_no integer, card_id text)`,
    [batch.batch_id, amount, input]);
    await client.query(`
      UPDATE public.compl_gift_card_batch_master SET assets_reserved_at=now(), reservation_error=NULL, updated_at=now() WHERE batch_id=$1`,
    [batchId]);
  });
}

async function getWalletToken(pool, partnerId) {
  const { rows: [token] } = await pool.query(`
    SELECT m.design_id, c.api_token FROM gift_card_design_master m
    JOIN aura_giftcard_stores_config c ON c.partner_id=m.partner_id
    WHERE m.partner_id=$1 AND m.status=1 AND c.active=true LIMIT 1`, [partnerId]);
  return token ?? null;
}

async function dispatchBatch(lambda, functionName, batchId) {
  const result = await lambda.send(new InvokeCommand({
    FunctionName: functionName,
    InvocationType: 'Event',
    Payload: Buffer.from(JSON.stringify({ bulkGiftCardBatchId: batchId })),
  }));
  if (result.StatusCode !== 202) throw new Error('Lambda did not accept bulk event');
}

module.exports = { getWalletToken, ATTEMPTS, dispatchBatch, BatchError, createGiftCardBatch, denomination, reserveBatch, transaction };
