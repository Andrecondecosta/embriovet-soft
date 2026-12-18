"""Próxima consulta obrigatória (ficha da égua e Trabalho diário).

Depois de gravar uma consulta no Diário clínico marca-se a seguinte — uma
tarefa 'observacao_clinica' no Trabalho diário, só uma por égua (marcar de
novo muda a data) — ou terminam-se as consultas da égua (só Gestor ou
Administrador, escrevendo TERMINAR). Terminar fecha só as consultas: DG,
confirmações e tratamentos continuam. Um exame novo recomeça o ciclo.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.deps import get_current_user, require_nivel
from modules.db import dia_de_hoje, get_connection
from modules.pages.animal_page import _obter_estadia_activa

router = APIRouter(prefix="/api/animais", tags=["consultas"])

TIPOS_CONSULTA = ("observacao_clinica", "primeira_observacao")
PALAVRA_TERMINAR = "TERMINAR"


def _erro(http_status: int, chave: str, **params):
    return HTTPException(http_status, {"code": chave, "params": params})


def _urgencia(dia: date) -> str:
    falta = (dia - dia_de_hoje()).days
    return "hoje" if falta <= 0 else "amanha" if falta == 1 else "observacao"


def _egua(cur, animal_id: int) -> tuple:
    cur.execute(
        "SELECT falta_proxima_consulta, consultas_terminadas_em FROM animais WHERE id = %s AND tipo IN ('egua', 'receptora')",
        (animal_id,),
    )
    row = cur.fetchone()
    if not row:
        raise _erro(404, "web.stays.error.animal_not_found")
    return row


def _marcada(cur, animal_id: int):
    """A próxima consulta por fazer (hoje ou à frente), se houver."""
    cur.execute(
        """
        SELECT id, data_tarefa, motivo FROM trabalho_diario
        WHERE animal_id = %s AND concluida = FALSE AND tipo = 'observacao_clinica' AND data_tarefa >= equicore_hoje()
        ORDER BY data_tarefa, id LIMIT 1
        """,
        (animal_id,),
    )
    return cur.fetchone()


def _inseminar(cur, animal_id: int):
    """A tarefa "Inseminar" por fazer (hoje ou à frente), se houver."""
    cur.execute(
        """SELECT id, data_tarefa, motivo FROM trabalho_diario
           WHERE animal_id = %s AND NOT concluida AND tipo = 'inseminar' AND data_tarefa >= equicore_hoje()
           ORDER BY data_tarefa, id LIMIT 1""",
        (animal_id,),
    )
    return cur.fetchone()


def _so_esta(cur, animal_id: int, dia: date, utilizador: str, manter_id: int | None = None) -> None:
    """Marcou-se a próxima consulta: as outras consultas já marcadas para a
    frente deixam de ser precisas (ex.: estava para amanhã, viu-se hoje e
    marcou-se outro dia). Fica a do dia escolhido (mesmo que seja amanhã).
    DG, tratamentos e inseminações não mexem."""
    cur.execute(
        """UPDATE trabalho_diario SET concluida = TRUE, cancelada = TRUE, data_conclusao = equicore_hoje(), concluida_por = %s,
                  observacoes_conclusao = 'Substituída pela próxima consulta marcada'
           WHERE animal_id = %s AND NOT concluida AND data_tarefa > equicore_hoje() AND data_tarefa <> %s
             AND tipo IN %s AND id IS DISTINCT FROM %s""",
        (utilizador[:50], animal_id, dia, TIPOS_CONSULTA, manter_id),
    )


def _observacoes(motivo: str | None) -> str:
    """O motivo guarda "Próxima consulta" ou "Próxima consulta: <obs>"."""
    return (motivo or "").partition(": ")[2] if (motivo or "").startswith("Próxima consulta") else ""


def gravou_consulta(cur, animal_id: int) -> None:
    """Chamado ao gravar uma consulta nova: falta marcar a próxima e, se as
    consultas estavam terminadas, recomeçam."""
    cur.execute(
        "UPDATE animais SET falta_proxima_consulta = TRUE, consultas_terminadas_em = NULL, consultas_terminadas_por = NULL WHERE id = %s",
        (animal_id,),
    )


@router.get("/{animal_id:int}/proxima-consulta")
def estado(animal_id: int, user: dict = Depends(get_current_user)):
    with get_connection() as conn:
        with conn.cursor() as cur:
            falta, terminadas = _egua(cur, animal_id)
            m = _marcada(cur, animal_id)
            # O que já está marcado (DG, tratamentos, inseminar…), para não
            # repetirem uma consulta no mesmo dia.
            cur.execute(
                """
                SELECT id, tipo, data_tarefa, motivo FROM trabalho_diario
                WHERE animal_id = %s AND concluida = FALSE AND data_tarefa >= equicore_hoje() AND tipo NOT IN %s
                ORDER BY data_tarefa, id LIMIT 10
                """,
                (animal_id, TIPOS_CONSULTA),
            )
            outras = [{"id": i, "tipo": t, "data": d.isoformat(), "motivo": mo} for i, t, d, mo in cur.fetchall()]
            ins = _inseminar(cur, animal_id)
    from backend.routers.embrioes import dias_receptora

    return {
        # Receptora: dia do ciclo (D0 = ovulação); a partir do D10 sugere-se PG.
        "receptora": dias_receptora([animal_id]).get(animal_id),
        # Já há uma marcada (ex.: viu-se a égua antes do dia): não falta.
        "falta": bool(falta) and not m,
        "terminadas": terminadas is not None,
        "marcada": {"id": m[0], "data": m[1].isoformat(), "observacoes": _observacoes(m[2])} if m else None,
        "outras": outras,
        # Inseminação marcada (da indução): pode ser a próxima consulta.
        "inseminar": {"id": ins[0], "data": ins[1].isoformat(), "motivo": ins[2]} if ins else None,
        "pode_terminar": user["nivel"] in ("Gestor", "Administrador"),
    }


class MarcarIn(BaseModel):
    data: date
    observacoes: str | None = Field(default=None, max_length=300)


@router.put("/{animal_id:int}/proxima-consulta")
def marcar(animal_id: int, d: MarcarIn, user: dict = Depends(get_current_user)):
    if d.data <= dia_de_hoje():
        raise _erro(422, "web.next_visit.error.future")
    obs = (d.observacoes or "").strip()
    motivo = f"Próxima consulta: {obs}" if obs else "Próxima consulta"
    with get_connection() as conn:
        with conn.cursor() as cur:
            _egua(cur, animal_id)
            m = _marcada(cur, animal_id)
            if m:
                # Só uma consulta marcada por égua: marcar de novo muda-a.
                cur.execute(
                    "UPDATE trabalho_diario SET data_tarefa = %s, motivo = %s, urgencia = %s, utilizador = %s WHERE id = %s",
                    (d.data, motivo, _urgencia(d.data), user["username"][:50], m[0]),
                )
                manter = m[0]
            else:
                cur.execute(
                    """
                    INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo, urgencia, criado_automaticamente, utilizador)
                    VALUES (%s, %s, %s, 'observacao_clinica', %s, %s, FALSE, %s) RETURNING id
                    """,
                    (animal_id, _obter_estadia_activa(animal_id), d.data, motivo, _urgencia(d.data), user["username"][:50]),
                )
                manter = cur.fetchone()[0]
            _so_esta(cur, animal_id, d.data, user["username"], manter)
            cur.execute(
                "UPDATE animais SET falta_proxima_consulta = FALSE, consultas_terminadas_em = NULL, consultas_terminadas_por = NULL WHERE id = %s",
                (animal_id,),
            )
        conn.commit()
    return {"ok": True}


class MudarIn(BaseModel):
    id: int
    data: date


class AutomaticasIn(BaseModel):
    tarefas: list[MudarIn] = Field(default_factory=list, max_length=20)


@router.put("/{animal_id:int}/proxima-consulta/automaticas")
def automaticas(animal_id: int, d: AutomaticasIn, user: dict = Depends(get_current_user)):
    """O que o sistema já marcou sozinho (DG, confirmações, verificar
    ovulação…) serve de próxima consulta: mudam-se as datas (se for preciso)
    em vez de marcar outra consulta por cima. Os tratamentos não contam (já
    têm o dia e não precisam de consulta)."""
    if any(x.data < dia_de_hoje() for x in d.tarefas):
        raise _erro(422, "web.next_visit.error.past")
    with get_connection() as conn:
        with conn.cursor() as cur:
            _egua(cur, animal_id)
            for x in d.tarefas:
                cur.execute(
                    """UPDATE trabalho_diario SET data_tarefa = %s, urgencia = CASE WHEN tipo IN ('inseminar', 'induzir') THEN urgencia ELSE %s END
                       WHERE id = %s AND animal_id = %s AND NOT concluida""",
                    (x.data, _urgencia(x.data), x.id, animal_id),
                )
            cur.execute(
                """SELECT 1 FROM trabalho_diario WHERE animal_id = %s AND NOT concluida AND data_tarefa >= equicore_hoje()
                   AND tipo NOT IN ('tratamento', 'induzir') LIMIT 1""",
                (animal_id,),
            )
            if not cur.fetchone():
                raise _erro(409, "web.next_visit.error.nothing_scheduled")
            cur.execute(
                "UPDATE animais SET falta_proxima_consulta = FALSE, consultas_terminadas_em = NULL, consultas_terminadas_por = NULL WHERE id = %s",
                (animal_id,),
            )
        conn.commit()
    return {"ok": True}


class TerminarIn(BaseModel):
    confirmacao: str


@router.post("/{animal_id:int}/terminar-consultas")
def terminar(animal_id: int, d: TerminarIn, user: dict = Depends(require_nivel("Gestor"))):
    if d.confirmacao.strip().upper() != PALAVRA_TERMINAR:
        raise _erro(422, "web.next_visit.error.word")
    with get_connection() as conn:
        with conn.cursor() as cur:
            _egua(cur, animal_id)
            cur.execute(
                """
                UPDATE trabalho_diario
                SET concluida = TRUE, cancelada = TRUE, data_conclusao = equicore_hoje(), concluida_por = %s,
                    observacoes_conclusao = 'Consultas terminadas'
                WHERE animal_id = %s AND concluida = FALSE AND tipo IN %s
                """,
                # Terminar também pára o "Verificar ovulação" (que se repete até haver OV).
                (user["username"][:50], animal_id, TIPOS_CONSULTA + ("verificar_ovulacao",)),
            )
            fechadas = cur.rowcount
            cur.execute(
                """UPDATE animais SET falta_proxima_consulta = FALSE, consultas_terminadas_em = NOW(), consultas_terminadas_por = %s
                   WHERE id = %s""",
                (user["username"][:50], animal_id),
            )
        conn.commit()
    return {"ok": True, "fechadas": fechadas}


def sem_proxima() -> list[dict]:
    """Éguas com consulta gravada e sem a próxima marcada (Trabalho diário)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT a.id, a.nome, a.tipo, d.nome FROM animais a LEFT JOIN dono d ON d.id = a.dono_id
                WHERE a.falta_proxima_consulta AND a.ativo IS NOT FALSE
                  AND NOT EXISTS (
                      SELECT 1 FROM trabalho_diario t
                      WHERE t.animal_id = a.id AND t.concluida = FALSE AND t.tipo = 'observacao_clinica' AND t.data_tarefa >= equicore_hoje()
                  )
                ORDER BY LOWER(a.nome)
                """
            )
            return [{"animal_id": i, "animal": n, "tipo": t, "dono": dn} for i, n, t, dn in cur.fetchall()]


class InseminacaoIn(BaseModel):
    data: date


@router.put("/{animal_id:int}/proxima-consulta/inseminacao")
def inseminacao_como_proxima(animal_id: int, d: InseminacaoIn, user: dict = Depends(get_current_user)):
    """A inseminação marcada é a próxima consulta: muda-se o dia dela (se
    for preciso) e não se marca outra consulta."""
    if d.data < dia_de_hoje():
        raise _erro(422, "web.next_visit.error.past")
    with get_connection() as conn:
        with conn.cursor() as cur:
            _egua(cur, animal_id)
            ins = _inseminar(cur, animal_id)
            if not ins:
                raise _erro(409, "web.next_visit.error.no_insemination")
            cur.execute("UPDATE trabalho_diario SET data_tarefa = %s WHERE id = %s", (d.data, ins[0]))
            _so_esta(cur, animal_id, d.data, user["username"])
            cur.execute(
                "UPDATE animais SET falta_proxima_consulta = FALSE, consultas_terminadas_em = NULL, consultas_terminadas_por = NULL WHERE id = %s",
                (animal_id,),
            )
        conn.commit()
    return {"ok": True}


# ── Depois da ovulação ────────────────────────────────────────────────────
# Ao gravar uma consulta com ovulação (OV) pergunta-se o passo seguinte:
# diagnóstico ou transferência de embrião (no dia escolhido), ou sem efeito
# (PG daqui a DIAS_PG_SEM_EFEITO dias). O dia escolhido é a próxima consulta.
# O diagnóstico já não se marca sozinho ao inseminar: marca-se aqui.

DIAS_PG_SEM_EFEITO = 5
TIPO_DECISAO = {"diagnostico": "diagnostico_gestacao", "transferencia": "transferencia_embriao", "sem_efeito": "tratamento"}


class AposOvulacaoIn(BaseModel):
    decisao: Literal["diagnostico", "transferencia", "sem_efeito"]
    data: date | None = None
    # Dia da ovulação (o da consulta), só para o texto da tarefa.
    ovulacao: date | None = None


@router.post("/{animal_id:int}/apos-ovulacao")
def apos_ovulacao(animal_id: int, d: AposOvulacaoIn, user: dict = Depends(get_current_user)):
    hoje = dia_de_hoje()
    ovulacao = d.ovulacao or hoje
    if d.decisao == "sem_efeito":
        dia = hoje + timedelta(days=DIAS_PG_SEM_EFEITO)
        motivo = f"Tratamento: PG — ovulação sem efeito ({ovulacao:%d/%m})"
    else:
        if d.data is None or d.data <= hoje:
            raise _erro(422, "web.next_visit.error.future")
        dia = d.data
        nome = "Diagnóstico de gestação" if d.decisao == "diagnostico" else "Transferência de embrião"
        motivo = f"{nome} — ovulação {ovulacao:%d/%m/%Y}"
    tipo = TIPO_DECISAO[d.decisao]
    estadia_id = _obter_estadia_activa(animal_id)
    if estadia_id is None:
        raise _erro(409, "web.animal.error.no_active_stay")
    with get_connection() as conn:
        with conn.cursor() as cur:
            _egua(cur, animal_id)
            # Diagnóstico / transferência: um só por fazer (escolher de novo muda o dia).
            feito = None
            if d.decisao != "sem_efeito":
                cur.execute(
                    """UPDATE trabalho_diario SET data_tarefa = %s, motivo = %s, urgencia = %s, utilizador = %s
                       WHERE id = (SELECT id FROM trabalho_diario WHERE animal_id = %s AND NOT concluida AND tipo = %s
                                   AND data_tarefa >= equicore_hoje() ORDER BY data_tarefa, id LIMIT 1)
                       RETURNING id""",
                    (dia, motivo, _urgencia(dia), user["username"][:50], animal_id, tipo),
                )
                feito = cur.fetchone()
            if not feito:
                cur.execute(
                    """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo, urgencia, criado_automaticamente, utilizador)
                       VALUES (%s, %s, %s, %s, %s, %s, FALSE, %s)""",
                    (animal_id, estadia_id, dia, tipo, motivo, _urgencia(dia), user["username"][:50]),
                )
            _so_esta(cur, animal_id, dia, user["username"])
            # O dia escolhido é a próxima consulta: não falta marcar outra.
            cur.execute(
                "UPDATE animais SET falta_proxima_consulta = FALSE, consultas_terminadas_em = NULL, consultas_terminadas_por = NULL WHERE id = %s",
                (animal_id,),
            )
        conn.commit()
    return {"ok": True, "tipo": tipo, "data": dia.isoformat()}
