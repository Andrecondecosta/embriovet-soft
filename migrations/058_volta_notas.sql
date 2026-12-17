-- 058: notas de cada cliente numa volta (o que mais se fez no cliente, além
-- do que a app junta sozinha — consultas, inseminações, TE, tarefas).
-- Pode ir na folha para faturar. Só acrescenta.
BEGIN;
ALTER TABLE volta_km ADD COLUMN IF NOT EXISTS notas TEXT;
COMMIT;
