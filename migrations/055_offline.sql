-- 055: trabalho offline (app no campo, sem rede).
-- 1) `equicore_hoje()`: o "hoje" de um pedido. Uma gravação feita offline e
--    enviada mais tarde traz o dia em que foi feita (X-Feito-Em) e as regras
--    que dependem de hoje (tarefas de hoje, datas no futuro…) usam esse dia.
--    Sem ele é o CURRENT_DATE de sempre.
-- 2) `pedidos_offline`: cada gravação traz um id único (X-Pedido); se chegar
--    duas vezes (o envio repetiu-se), devolve-se a mesma resposta e não se
--    grava de novo. Só acrescenta.
BEGIN;
CREATE OR REPLACE FUNCTION equicore_hoje() RETURNS date
    LANGUAGE sql STABLE
AS $$ SELECT COALESCE(NULLIF(current_setting('equicore.hoje', true), '')::date, CURRENT_DATE) $$;

CREATE TABLE IF NOT EXISTS pedidos_offline (
    id UUID PRIMARY KEY,
    metodo VARCHAR(10) NOT NULL,
    caminho TEXT NOT NULL,
    -- NULL enquanto está a ser tratado.
    estado INTEGER,
    resposta TEXT,
    feito_em DATE,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pedidos_offline_criado ON pedidos_offline (criado_em);
COMMIT;
