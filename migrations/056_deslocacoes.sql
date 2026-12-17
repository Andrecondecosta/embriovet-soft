-- 056: deslocações (km) — cada veterinário faz voltas que saem da clínica e
-- voltam à clínica; em cada cliente fica uma paragem (ponto GPS de quando se
-- grava algo numa égua externa, ou "Cheguei a…"). Os km pela estrada
-- repartem-se pelos clientes: cada troço de estrada é pago pelos clientes que
-- precisaram dele. Faturam-se por cliente (área Deslocações). Só acrescenta
-- (a quantidade faturada passa a aceitar décimas: km).
BEGIN;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS clinica_lat NUMERIC(9, 6);
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS clinica_lng NUMERIC(9, 6);

CREATE TABLE IF NOT EXISTS voltas (
    id SERIAL PRIMARY KEY,
    utilizador VARCHAR(50) NOT NULL,
    data DATE NOT NULL,
    iniciada_em TIMESTAMPTZ,
    terminada_em TIMESTAMPTZ,
    -- Km pela estrada (clínica → paragens → clínica) e se veio do mapa ou é estimativa.
    km NUMERIC(8, 1),
    km_estimado BOOLEAN NOT NULL DEFAULT FALSE,
    -- Km acertados à mão no fim do dia (a repartição segue as mesmas partes).
    km_ajustado NUMERIC(8, 1),
    calculada_em TIMESTAMPTZ,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_voltas_utilizador_data ON voltas (utilizador, data);

CREATE TABLE IF NOT EXISTS volta_paragens (
    id SERIAL PRIMARY KEY,
    volta_id INTEGER NOT NULL REFERENCES voltas(id) ON DELETE CASCADE,
    dono_id INTEGER NOT NULL REFERENCES dono(id),
    animal_id INTEGER REFERENCES animais(id),
    em TIMESTAMPTZ NOT NULL,
    lat NUMERIC(9, 6),
    lng NUMERIC(9, 6),
    -- 'gps' (do aparelho), 'cliente' (o ponto guardado da égua externa).
    origem_ponto VARCHAR(10),
    manual BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_volta_paragens_volta ON volta_paragens (volta_id);

-- A parte de cada cliente numa volta (é isto que se fatura).
CREATE TABLE IF NOT EXISTS volta_km (
    id SERIAL PRIMARY KEY,
    volta_id INTEGER NOT NULL REFERENCES voltas(id) ON DELETE CASCADE,
    dono_id INTEGER NOT NULL REFERENCES dono(id),
    km NUMERIC(8, 1) NOT NULL,
    UNIQUE (volta_id, dono_id)
);

ALTER TABLE faturacao_linhas ALTER COLUMN quantidade TYPE NUMERIC(12, 1);
ALTER TABLE faturacao_linhas DROP CONSTRAINT IF EXISTS faturacao_linhas_tipo_check;
ALTER TABLE faturacao_linhas ADD CONSTRAINT faturacao_linhas_tipo_check
    CHECK (tipo IN ('estadia', 'armazenamento', 'embriao', 'deslocacao'));
COMMIT;
