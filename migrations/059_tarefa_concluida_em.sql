-- 059: hora a que se confirmou uma tarefa (tratamento feito) — para o
-- tratamento entrar no historial da égua na hora certa. Só acrescenta.
BEGIN;
ALTER TABLE trabalho_diario ADD COLUMN IF NOT EXISTS concluida_em TIMESTAMP;
COMMIT;
