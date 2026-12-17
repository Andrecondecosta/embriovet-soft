-- 057: km de cada cliente editados à mão no diário das deslocações (ficam
-- como estão quando a volta se recalcula; "repor" volta ao calculado).
-- Só acrescenta.
BEGIN;
ALTER TABLE voltas ADD COLUMN IF NOT EXISTS partes_manuais BOOLEAN NOT NULL DEFAULT FALSE;
COMMIT;
