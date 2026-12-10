-- 052: embriões congelados também se faturam (aluguer de espaço no
-- contentor: embriões × dias). Só alarga o CHECK do tipo da linha faturada.
BEGIN;
ALTER TABLE faturacao_linhas DROP CONSTRAINT IF EXISTS faturacao_linhas_tipo_check;
ALTER TABLE faturacao_linhas ADD CONSTRAINT faturacao_linhas_tipo_check
    CHECK (tipo IN ('estadia', 'armazenamento', 'embriao'));
COMMIT;
