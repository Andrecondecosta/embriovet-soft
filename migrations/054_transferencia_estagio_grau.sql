-- 054: estágio e grau (qualidade) do embrião transferido para a receptora
-- (os congelados já os têm em `embrioes`). Só acrescenta.
BEGIN;
ALTER TABLE transferencias_embriao ADD COLUMN IF NOT EXISTS estagio VARCHAR(30)
    CHECK (estagio IN ('morula', 'blastocisto_inicial', 'blastocisto', 'blastocisto_expandido'));
ALTER TABLE transferencias_embriao ADD COLUMN IF NOT EXISTS grau INTEGER CHECK (grau BETWEEN 1 AND 4);
COMMIT;
