-- 051: embriões congelados — cada um num contentor (os do sémen), canister e
-- andar, com o seu proprietário (pode não ser o dono da dadora). Usam-se
-- depois numa inovulação na receptora. Também o proprietário do embrião
-- transferido, e de que embrião congelado veio uma inovulação. Só acrescenta.
BEGIN;
CREATE TABLE IF NOT EXISTS embrioes (
    id SERIAL PRIMARY KEY,
    dadora_id INTEGER NOT NULL REFERENCES animais(id),
    garanhao VARCHAR(200),
    animal_id_garanhao INTEGER REFERENCES animais(id),
    dono_id INTEGER NOT NULL REFERENCES dono(id),
    -- Dia da inseminação da dadora (a idade do embrião conta a partir daqui).
    data_fecundacao DATE NOT NULL,
    data_congelacao DATE NOT NULL,
    contentor_id INTEGER NOT NULL REFERENCES contentores(id) ON DELETE RESTRICT,
    canister INTEGER NOT NULL CHECK (canister BETWEEN 1 AND 10),
    andar INTEGER NOT NULL CHECK (andar IN (1, 2)),
    estado VARCHAR(20) NOT NULL DEFAULT 'congelado' CHECK (estado IN ('congelado', 'inovulado')),
    transferencia_id INTEGER REFERENCES transferencias_embriao(id),
    receptora_id INTEGER REFERENCES animais(id),
    operation_id_receptora UUID,
    data_inovulacao DATE,
    criado_por VARCHAR(50),
    criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_embrioes_contentor ON embrioes (contentor_id) WHERE estado = 'congelado';
ALTER TABLE transferencias_embriao ADD COLUMN IF NOT EXISTS dono_id INTEGER REFERENCES dono(id);
ALTER TABLE transferencias_embriao ADD COLUMN IF NOT EXISTS embriao_id INTEGER REFERENCES embrioes(id);
COMMIT;
