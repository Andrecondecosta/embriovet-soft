"""Transferência de embrião (no dia marcado depois da ovulação da dadora).

A página mostra a dadora com o embrião (mãe × pai — o pai é o garanhão da
última inseminação dela) e todas as receptoras ativas, cada uma com o
resumo clínico (dias desde a ovulação, último exame, último registo,
proprietário, estado reprodutivo). Escolhem-se uma ou mais receptoras, cada
uma com o dia do diagnóstico (normalmente só uma; os outros embriões podem
congelar-se — por agora fica a contagem) — ou "sem embrião" (não transferido).

Na receptora o embrião fica como uma inseminação (sémen fresco, sem
palhetas) com a data da inseminação da dadora (a idade do embrião), ligada
à transferência: o diagnóstico, as confirmações D+28/D+45 e o parto
previsto seguem o mesmo caminho das inseminações. A dadora fica com o
registo de transferido ou não, e falta marcar-lhe a próxima consulta.
"""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.deps import get_current_user
from backend.routers.consultas import gravou_consulta
from backend.routers.estadias import estado_reprodutivo
from modules.db import get_connection
from modules.repositories.insemination_repo import registar_inseminacao_completa

router = APIRouter(prefix="/api/animais", tags=["embrioes"])

# Houve ovulação no registo: OV num folículo de um dos ovários (ou o antigo OVU "sim").
SQL_OVULOU = """(r.dados->'OE'->'foliculos' @> '[{"achados": ["OV"]}]'
                 OR r.dados->'OD'->'foliculos' @> '[{"achados": ["OV"]}]'
                 OR r.dados->'OVU'->>'ovulacao' = 'sim')"""


def _erro(http_status: int, chave: str, **params):
    return HTTPException(http_status, {"code": chave, "params": params})


def _dadora(cur, animal_id: int) -> dict:
    cur.execute(
        "SELECT a.id, a.nome, a.dono_id, d.nome FROM animais a LEFT JOIN dono d ON d.id = a.dono_id WHERE a.id = %s AND a.tipo = 'egua'",
        (animal_id,),
    )
    row = cur.fetchone()
    if not row:
        raise _erro(404, "web.animal.error.not_found")
    # O embrião: a última inseminação da dadora (o pai é o garanhão dela).
    cur.execute(
        """
        SELECT i.operation_id::text, MIN(i.data_inseminacao), MIN(COALESCE(g.nome, i.garanhao)),
               MIN(i.animal_id_garanhao), MIN(COALESCE(i.resultado, 'pendente'))
        FROM inseminacoes i LEFT JOIN animais g ON g.id = i.animal_id_garanhao
        WHERE i.animal_id_egua = %s AND i.operation_id IS NOT NULL
        GROUP BY i.operation_id ORDER BY MIN(i.data_inseminacao) DESC, MIN(i.id) DESC LIMIT 1
        """,
        (animal_id,),
    )
    ins = cur.fetchone()
    cur.execute(
        f"SELECT MAX(r.data_registo) FROM registo_clinico r WHERE r.animal_id = %s AND {SQL_OVULOU}",
        (animal_id,),
    )
    ovulacao = cur.fetchone()[0]
    cur.execute(
        """SELECT id, data_tarefa FROM trabalho_diario
           WHERE animal_id = %s AND NOT concluida AND tipo = 'transferencia_embriao' ORDER BY data_tarefa, id LIMIT 1""",
        (animal_id,),
    )
    tarefa = cur.fetchone()
    return {
        "id": row[0],
        "nome": row[1],
        "dono_id": row[2],
        "proprietario": row[3],
        "inseminacao": {
            "ref": ins[0], "data": ins[1].isoformat(), "garanhao": ins[2], "animal_id_garanhao": ins[3], "resultado": ins[4],
        } if ins else None,
        "ovulacao": ovulacao.date().isoformat() if ovulacao else None,
        "tarefa": {"id": tarefa[0], "data": tarefa[1].isoformat()} if tarefa else None,
    }


@router.get("/{animal_id:int}/transferencia")
def pagina(animal_id: int, _user: dict = Depends(get_current_user)):
    with get_connection() as conn:
        with conn.cursor() as cur:
            dadora = _dadora(cur, animal_id)
            # Todas as receptoras ativas, com o último exame e a última ovulação.
            cur.execute(
                f"""
                SELECT a.id, a.nome, d.nome,
                       (SELECT e.tipo_registo FROM estadias e WHERE e.animal_id = a.id AND e.data_saida IS NULL
                         ORDER BY e.data_entrada DESC, e.id DESC LIMIT 1),
                       u.data_registo, u.dados,
                       (SELECT MAX(r.data_registo) FROM registo_clinico r WHERE r.animal_id = a.id AND {SQL_OVULOU})
                FROM animais a
                LEFT JOIN dono d ON d.id = a.dono_id
                LEFT JOIN LATERAL (
                    SELECT r.data_registo, r.dados FROM registo_clinico r WHERE r.animal_id = a.id
                    ORDER BY r.data_registo DESC, r.id DESC LIMIT 1
                ) u ON TRUE
                WHERE a.ativo = TRUE AND a.tipo = 'receptora'
                ORDER BY LOWER(a.nome)
                """
            )
            linhas = cur.fetchall()
    repro = estado_reprodutivo([r[0] for r in linhas])
    hoje = date.today()
    receptoras = []
    for rid, nome, dono, em_aberto, ultimo, dados, ovulacao in linhas:
        receptoras.append({
            "id": rid,
            "nome": nome,
            "proprietario": dono,
            "em_aberto": em_aberto,
            "ultimo_registo": ultimo.date().isoformat() if ultimo else None,
            "ultimo_exame": dados or None,
            "ovulacao": ovulacao.date().isoformat() if ovulacao else None,
            "dias_ovulacao": (hoje - ovulacao.date()).days if ovulacao else None,
            "repro": repro.get(rid),
        })
    return {"dadora": dadora, "receptoras": receptoras}


class Embriao(BaseModel):
    receptora_id: int
    data_diagnostico: date


class TransferenciaIn(BaseModel):
    transferido: bool
    # Normalmente um só (uma receptora); os outros embriões podem congelar-se.
    embrioes: list[Embriao] = Field(default_factory=list, max_length=10)
    congelados: int = Field(default=0, ge=0, le=50)


def _entrada_receptora(cur, receptora_id: int, dono_id: int | None, utilizador: str) -> int:
    """A entrada em aberto da receptora; sem nenhuma, abre-se uma visita
    (motivo embrião) para o embrião, o DG e as confirmações ficarem nela."""
    cur.execute(
        "SELECT id FROM estadias WHERE animal_id = %s AND data_saida IS NULL ORDER BY id LIMIT 1",
        (receptora_id,),
    )
    row = cur.fetchone()
    if row:
        return row[0]
    cur.execute(
        """INSERT INTO estadias (tipo_registo, animal_id, dono_id, data_entrada, motivo, estado, criado_por)
           VALUES ('visita', %s, %s, CURRENT_DATE, 'embriao', 'visitante', %s) RETURNING id""",
        (receptora_id, dono_id, utilizador[:50]),
    )
    return cur.fetchone()[0]


@router.post("/{animal_id:int}/transferencia")
def transferir(animal_id: int, d: TransferenciaIn, user: dict = Depends(get_current_user)):
    hoje = date.today()
    if d.transferido and not d.embrioes:
        raise _erro(422, "web.embryo.error.choose_recipient")
    if not d.transferido and d.embrioes:
        raise _erro(422, "web.embryo.error.no_embryo_with_recipients")
    if len({e.receptora_id for e in d.embrioes}) != len(d.embrioes):
        raise _erro(422, "web.embryo.error.same_recipient")
    if any(e.data_diagnostico <= hoje for e in d.embrioes):
        raise _erro(422, "web.next_visit.error.future")
    with get_connection() as conn:
        with conn.cursor() as cur:
            dadora = _dadora(cur, animal_id)
            ins = dadora["inseminacao"]
            if not ins:
                raise _erro(409, "web.embryo.error.no_insemination")
            cur.execute(
                "SELECT id, nome, dono_id FROM animais WHERE id = ANY(%s) AND tipo = 'receptora' AND ativo = TRUE",
                ([e.receptora_id for e in d.embrioes],),
            )
            receptoras = {r[0]: r for r in cur.fetchall()}
            if len(receptoras) != len(d.embrioes):
                raise _erro(422, "web.embryo.error.not_recipient")
            # A entrada de cada receptora (abre-se uma visita se não tiver).
            entradas = {
                e.receptora_id: _entrada_receptora(cur, e.receptora_id, receptoras[e.receptora_id][2] or dadora["dono_id"], user["username"])
                for e in d.embrioes
            }
        conn.commit()

    # O embrião em cada receptora: uma "inseminação" com o pai, com a data da
    # inseminação da dadora (a idade do embrião conta para o DG e o parto).
    data_embriao = date.fromisoformat(ins["data"])
    ops: dict[int, str] = {}
    for e in d.embrioes:
        r = registar_inseminacao_completa(
            animal_id_egua=e.receptora_id,
            estadia_id=entradas[e.receptora_id],
            dono_id=dadora["dono_id"] or receptoras[e.receptora_id][2],
            garanhao_nome=ins["garanhao"],
            data_inseminacao=data_embriao,
            registros=[],
            fresco=True,
            criar_tarefa_d1=False,
            observacoes=f"Embrião de {dadora['nome']} × {ins['garanhao']} — transferido a {hoje:%d/%m/%Y}",
            utilizador=user["username"],
        )
        ops[e.receptora_id] = r["operation_id"]

    with get_connection() as conn:
        with conn.cursor() as cur:
            for n, e in enumerate(d.embrioes or [None]):
                cur.execute(
                    """INSERT INTO transferencias_embriao (dadora_id, garanhao, animal_id_garanhao, operation_id_dadora,
                           data_transferencia, transferido, receptora_id, operation_id_receptora, data_diagnostico,
                           embrioes_congelados, utilizador)
                       VALUES (%s, %s, %s, %s::uuid, %s, %s, %s, %s::uuid, %s, %s, %s) RETURNING id""",
                    (
                        animal_id, ins["garanhao"], ins["animal_id_garanhao"], ins["ref"], hoje, d.transferido,
                        e and e.receptora_id, e and ops[e.receptora_id], e and e.data_diagnostico,
                        # Os congelados contam-se uma vez (na primeira linha).
                        d.congelados if n == 0 else 0, user["username"][:50],
                    ),
                )
                tid = cur.fetchone()[0]
                if e is None:
                    continue
                cur.execute("UPDATE inseminacoes SET transferencia_id = %s WHERE operation_id = %s::uuid", (tid, ops[e.receptora_id]))
                # O diagnóstico da receptora no dia escolhido.
                cur.execute(
                    """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo, urgencia, criado_automaticamente, utilizador)
                       VALUES (%s, %s, %s, 'diagnostico_gestacao', %s, %s, FALSE, %s)""",
                    (
                        e.receptora_id, entradas[e.receptora_id], e.data_diagnostico,
                        f"Diagnóstico de gestação — embrião de {dadora['nome']} × {ins['garanhao']}"[:500],
                        "amanha" if (e.data_diagnostico - hoje).days == 1 else "observacao", user["username"][:50],
                    ),
                )
            # A dadora: a transferência fica feita (ou sem embrião), a
            # inseminação fecha (o embrião saiu) e falta a próxima consulta.
            nota = "Embrião transferido" if d.transferido else "Sem embrião"
            cur.execute(
                """UPDATE trabalho_diario SET concluida = TRUE, data_conclusao = CURRENT_DATE, concluida_por = %s,
                          observacoes_conclusao = %s
                   WHERE animal_id = %s AND NOT concluida AND tipo = 'transferencia_embriao'""",
                (user["username"][:50], nota, animal_id),
            )
            cur.execute(
                """UPDATE inseminacoes SET resultado = 'falhou', data_resultado = %s, atualizado = TRUE
                   WHERE operation_id = %s::uuid AND COALESCE(resultado, 'pendente') = 'pendente'""",
                (hoje, ins["ref"]),
            )
            gravou_consulta(cur, animal_id)
        conn.commit()
    return {"ok": True, "transferidos": len(d.embrioes)}
