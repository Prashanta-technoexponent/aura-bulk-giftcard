-- Run once, after schema.sql. Both checks must return no rows.
SELECT card_id, count(*) FROM public.gift_card_master GROUP BY card_id HAVING count(*) > 1;
SELECT lower(card_id), count(*) FROM public.gift_card_master GROUP BY lower(card_id) HAVING count(*) > 1;

-- Run each statement on its own (CONCURRENTLY cannot run inside a transaction).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS gift_card_master_card_id_uq
    ON public.gift_card_master (card_id);
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS gift_card_master_card_id_lower_uq
    ON public.gift_card_master (lower(card_id));
