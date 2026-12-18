// Creates ONE gift card, top to bottom.
const { ATTEMPTS, transaction } = require('./util');

const batchTable = 'public.compl_gift_card_batch_master';
const assetTable = 'public.compl_gift_card_assets_master';
// A claim hides the card from other runs. It expires by itself if a Lambda dies.
const CARD_LEASE_SECONDS = 300;

// Order: card row (inactive, zero balance) -> wallet -> PDF -> S3 -> activate.
// No transaction or connection is held while calling the wallet API or S3.
async function generation(pool, assetId, adapters) {
 const { rows: [card] } = await pool.query(`
  WITH claimed AS (
    UPDATE ${assetTable} a SET retry_due_at = now() + make_interval(secs => $3)
    FROM ${batchTable} b
    WHERE a.asset_id = $1 AND b.batch_id = a.batch_id AND b.status = 'processing'
      AND a.status IN ('pending','issued','failed') AND a.retry_count < $2 AND a.retry_due_at <= now()
    RETURNING a.*, b.partner_id, b.currency, b.per_card_amount
  )
  SELECT claimed.*,
        COALESCE(NULLIF(c.complimentary_logo_url, ''), p.partner_image_url) AS complimentary_logo_url,
         p.partner_name,
         p.partner_category_name,
          c.complimentary_store_name,
          c.complimentary_pdf_title,
          c.complimentary_pdf_sub_title,
          c.complimentary_pdf_store_url 
    FROM claimed
    LEFT JOIN public.aura_giftcard_stores_config c ON c.partner_id = claimed.partner_id
    LEFT JOIN public.aura_partner p ON p.partner_id = claimed.partner_id`,
  [assetId, ATTEMPTS, CARD_LEASE_SECONDS]);
  if (!card) return false;   // finished, or another run owns it
  const resumeFrom = !card.wallet_pass_ref || !card.wallet_url ? 'wallet'
                 : !card.pdf_s3_key ? 'pdf_s3' : 'activate';
  console.log('Card start', { assetId, seq: card.seq_no, resumeFrom, previousError: card.last_error, retry: card.retry_count });

  let stage = 'card';
  try {
    // 1. Create the card. It cannot be redeemed until step 5.
    await pool.query(`
      INSERT INTO public.gift_card_master
        (source_order_id, card_id, issuing_partner, currency, current_balance, opening_balance, status, gift_card_source, issued_at)
      VALUES ($1,$2,$3,$4,0,0,'inactive','complementary',now())
      ON CONFLICT (card_id) DO NOTHING`, [card.batch_id, card.card_id, card.partner_id, card.currency]);
    const { rows: [owned] } = await pool.query(
      'SELECT 1 FROM public.gift_card_master WHERE card_id=$1',
      [card.card_id]);
    if (!owned) throw Object.assign(new Error('Card ID belongs to another card'), { terminal: true });

    // 2. Wallet pass
    if (!card.wallet_pass_ref || !card.wallet_url) {
      stage = 'wallet';
      const pass = await adapters.wallet(card, pool);
      if (pass === null) {   // no wallet slot: release the claim
        await pool.query(`UPDATE ${assetTable} SET retry_due_at=now() WHERE asset_id=$1`, [assetId]);
        return false;
      }
      await transaction(pool, async client => {
        await client.query(`
          UPDATE ${assetTable} SET status='issued', wallet_pass_ref=$2, wallet_url=$3, last_error=NULL WHERE asset_id=$1`,
        [assetId, pass.id, pass.url]);
        await client.query(`
          INSERT INTO public.aura_digital_wallet_giftcard_customer
            (member_id, partner_id, digital_wallet_id, pass_id, wallet_url, metadata, card_id)
          VALUES (NULL,$1,$2,$3,$4,$5,$6)
          ON CONFLICT (partner_id, card_id) DO NOTHING`,
        [card.partner_id, pass.id, pass.passId, pass.url, JSON.stringify(pass.raw), card.card_id]);
      });
      Object.assign(card, { wallet_pass_ref: pass.id, wallet_url: pass.url });
    }

    // 3 and 4. Render PDF and upload to S3
    if (!card.pdf_s3_key) {
      stage = 'pdf_s3';
      card.pdf_s3_key = await adapters.store(
        { batch_id: card.batch_id, partner_id: card.partner_id },
        card,
        card.wallet_url
      );
      await pool.query(`UPDATE ${assetTable} SET pdf_s3_key=$2 WHERE asset_id=$1`,
        [assetId, card.pdf_s3_key]);
    }

    // 5. Fund and activate, together with marking the asset completed
    stage = 'activate';
    await transaction(pool, async client => {
      const { rowCount } = await client.query(`
        UPDATE public.gift_card_master SET current_balance=$2, opening_balance=$2, status='active',
          is_pass_created=1, issued_at=now(), updated_at=now()
        WHERE card_id=$1
          AND status='inactive' AND current_balance=0`,
      [card.card_id, card.denomination]);
      if (rowCount !== 1) throw Object.assign(new Error('Unexpected card state'), { terminal: true });
      await client.query(`
        UPDATE ${assetTable} SET status='completed', last_error=NULL, completed_at=now() WHERE asset_id=$1`, [assetId]);
    });
    return true;
  } catch (error) {
    console.log(error);
    const http = stage === 'wallet' ? error.response?.status : undefined;
    // Only a rejected request is permanent. Rate limits and server errors are retried later.
    const terminal = Boolean(error.terminal) || (http >= 400 && http < 500 && ![403, 408, 409, 429].includes(http));
    await failStage(pool, assetId, http ? 'wallet_http_' + http : stage, terminal);
    return true;
  }
}

async function failStage(client, assetId, stage, terminal = false) {
  await client.query(`
    UPDATE ${assetTable} SET status='failed', last_error=$2, retry_count=CASE WHEN $4 THEN $3 ELSE retry_count+1 END,
      retry_due_at=now()+make_interval(secs => 60 * power(2, retry_count)),
      rendered_pdf=CASE WHEN $4 OR retry_count+1 >= $3 THEN NULL ELSE rendered_pdf END
    WHERE asset_id=$1`, [assetId, stage, ATTEMPTS, terminal]);
  console.warn('Bulk gift card stage failed', { assetId, stage });
}

module.exports = { generation };
