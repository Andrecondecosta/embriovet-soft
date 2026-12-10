-- 050: transferências de embrião — da dadora (mãe, com o pai da inseminação)
-- para uma receptora (normalmente só uma; os outros podem congelar-se), ou
-- "sem embrião" (não transferido). Na
-- receptora o embrião fica como uma inseminação ligada aqui (o DG, as
-- confirmações e o parto seguem o mesmo caminho). Só acrescenta.
BEGIN;
CREATE TABLE IF NOT EXISTS transferencias_embriao (
    id SERIAL PRIMARY KEY,
    dadora_id INTEGER NOT NULL REFERENCES animais(id),
    garanhao VARCHAR(200),
    animal_id_garanhao INTEGER REFERENCES animais(id),
    operation_id_dadora UUID,
    data_transferencia DATE NOT NULL,
    transferido BOOLEAN NOT NULL,
    receptora_id INTEGER REFERENCES animais(id),
    operation_id_receptora UUID,
    data_diagnostico DATE,
    -- Os outros embriões do lavado que se congelam (o contentor de
    -- embriões vem depois; por agora fica a contagem).
    embrioes_congelados INTEGER NOT NULL DEFAULT 0 CHECK (embrioes_congelados >= 0),
    utilizador VARCHAR(50),
    criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (transferido = (receptora_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_transf_embriao_dadora ON transferencias_embriao (dadora_id);
CREATE INDEX IF NOT EXISTS idx_transf_embriao_receptora ON transferencias_embriao (receptora_id);
ALTER TABLE inseminacoes ADD COLUMN IF NOT EXISTS transferencia_id INTEGER REFERENCES transferencias_embriao(id);
COMMIT;
