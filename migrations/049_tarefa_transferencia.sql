-- 049: tarefa "transferência de embrião" — escolhida no quadro que abre ao
-- marcar ovulação numa consulta. Só alarga o CHECK do tipo.
BEGIN;
ALTER TABLE trabalho_diario DROP CONSTRAINT IF EXISTS trabalho_diario_tipo_check;
ALTER TABLE trabalho_diario
    ADD CONSTRAINT trabalho_diario_tipo_check
    CHECK (tipo IN (
        'observacao_clinica',
        'diagnostico_gestacao',
        'confirmacao_gestacao',
        'segunda_confirmacao',
        'parto_previsto',
        'tratamento',
        'primeira_observacao',
        'verificar_ovulacao',
        'pre_parto',
        'colheita',
        'inseminar',
        'induzir',
        'transferencia_embriao'
    ));
COMMIT;
