// Everything about the wallet pass API: the HTTP call, retry and pacing.
const axios = require('axios');

async function generateWallet(card, getToken) {
  if (process.env.BULK_WALLET_IDEMPOTENT !== 'true') throw new Error('Wallet idempotency unconfirmed');
  const token = await getToken(card.partner_id);
  if (!token?.api_token || token.design_id == null) throw new Error('Missing wallet design');
  const base = new URL(process.env.PASS_API_URL);
  if (base.protocol !== 'https:') throw new Error('Invalid wallet URL');
  const reference = card.card_id;
  const { data: response } = await retryWallet(() => axios.post(new URL('/api/v1/passes', base).href, {
    member_code: card.card_id, reference, design_id: token.design_id, pass_type: 'gift_card',
    initial_balance: card.denomination
  }, {
    headers: { 'X-API-Key': token.api_token, 'Idempotency-Key': reference },
    maxRedirects: 0, timeout: 10000
  }), undefined, () => console.warn('Bulk wallet firewall response', { assetId: card.asset_id, status: 403 }));
  const pass = response?.data;
  if (!pass?.id || typeof pass.walletUrl !== 'string' || new URL(pass.walletUrl).protocol !== 'https:') {
    throw new Error('Invalid wallet result');
  }
  return { id: String(pass.id), url: pass.walletUrl, passId: pass.passId ?? null, raw: pass };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const TRIES = 3;

// Retries rate limits, firewall 403s, server errors and network errors.
// Safe only if the pass API honours the Idempotency-Key that worker.js sends.
async function retryWallet(call, sleep = pause, onForbidden = () => {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const status = error.response?.status;
      if (status === 403) onForbidden();
      const retryable = !status || status === 403 || status === 429 || status >= 500;
      if (!retryable || attempt >= TRIES) throw error;
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }
}

// Spaces the start of wallet calls across all Lambda instances.
// Books a time slot in one statement, so no lock or transaction is held.
// Returns null if the queue is over 30s long; a later run picks the card up.
async function withWalletSlot(db, action, sleep = pause) {
  const gapMs = Number(process.env.WALLET_MIN_INTERVAL_MS || 500);
  const { rows: [slot] } = await db.query(`
    UPDATE public.compl_giftcard_wallet_pacing
    SET next_request_at = greatest(next_request_at, clock_timestamp()) + make_interval(secs => $1::double precision / 1000)
    WHERE singleton AND next_request_at <= clock_timestamp() + interval '30 seconds'
    RETURNING greatest(0, extract(epoch FROM next_request_at - clock_timestamp()) * 1000 - $1::double precision) AS wait_ms`,
  [gapMs]);
  if (!slot) return null;
  await sleep(Number(slot.wait_ms));
  return action();
}

module.exports = { generateWallet, retryWallet, withWalletSlot };
