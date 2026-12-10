-- 053: receber embriões de fora (a mãe e o pai podem não estar na app: fica
-- o nome), com estágio, grau e dia; a faturação conta do dia em que chegam.
-- Saídas além da inovulação: enviar/devolver para fora e descartar.
-- Só acrescenta (alarga colunas e CHECKs; nada é apagado).
BEGIN;
ALTER TABLE embrioes ALTER COLUMN dadora_id DROP NOT NULL;
ALTER TABLE embrioes ALTER COLUMN data_fecundacao DROP NOT NULL;
ALTER TABLE embrioes ADD COLUMN IF NOT EXISTS mae_nome VARCHAR(200);
ALTER TABLE embrioes ADD COLUMN IF NOT EXISTS origem VARCHAR(200);
ALTER TABLE embrioes ADD COLUMN IF NOT EXISTS estagio VARCHAR(30)
    CHECK (estagio IN ('morula', 'blastocisto_inicial', 'blastocisto', 'blastocisto_expandido'));
ALTER TABLE embrioes ADD COLUMN IF NOT EXISTS grau INTEGER CHECK (grau BETWEEN 1 AND 4);
ALTER TABLE embrioes ADD COLUMN IF NOT EXISTS dia_embriao INTEGER CHECK (dia_embriao BETWEEN 6 AND 9);
-- Dia em que entrou no contentor (congelado aqui ou recebido): a faturação conta daqui.
ALTER TABLE embrioes ADD COLUMN IF NOT EXISTS data_entrada DATE;
UPDATE embrioes SET data_entrada = data_congelacao WHERE data_entrada IS NULL;
ALTER TABLE embrioes ADD COLUMN IF NOT EXISTS data_saida DATE;
ALTER TABLE embrioes ADD COLUMN IF NOT EXISTS saida_destino VARCHAR(200);
ALTER TABLE embrioes ADD COLUMN IF NOT EXISTS saida_motivo TEXT;
ALTER TABLE embrioes ADD COLUMN IF NOT EXISTS saida_por VARCHAR(50);
ALTER TABLE embrioes DROP CONSTRAINT IF EXISTS embrioes_estado_check;
ALTER TABLE embrioes ADD CONSTRAINT embrioes_estado_check
    CHECK (estado IN ('congelado', 'inovulado', 'enviado', 'descartado'));
ALTER TABLE embrioes DROP CONSTRAINT IF EXISTS embrioes_mae_check;
ALTER TABLE embrioes ADD CONSTRAINT embrioes_mae_check CHECK (dadora_id IS NOT NULL OR mae_nome IS NOT NULL);
-- Inovulação de um embrião recebido: a mãe pode não estar na app.
ALTER TABLE transferencias_embriao ALTER COLUMN dadora_id DROP NOT NULL;
ALTER TABLE transferencias_embriao ADD COLUMN IF NOT EXISTS mae_nome VARCHAR(200);
COMMIT;
