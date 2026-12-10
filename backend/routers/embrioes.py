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
    # De quem é o embrião (por omissão o dono da dadora; pode ser outro).
    dono_id: int | None = None


class Congelado(BaseModel):
    """Um embrião que se congela: proprietário e lugar no contentor."""
    dono_id: int | None = None
    contentor_id: int
    canister: int = Field(ge=1, le=10)
    andar: int = Field(ge=1, le=2)


class TransferenciaIn(BaseModel):
    # Normalmente um só (uma receptora); os outros embriões podem congelar-se.
    # Sem receptora e sem congelados = sem embrião.
    embrioes: list[Embriao] = Field(default_factory=list, max_length=10)
    congelados: list[Congelado] = Field(default_factory=list, max_length=30)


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


def _receptoras(cur, ids: list[int]) -> dict[int, tuple]:
    cur.execute(
        "SELECT id, nome, dono_id FROM animais WHERE id = ANY(%s) AND tipo = 'receptora' AND ativo = TRUE",
        (ids,),
    )
    rec = {r[0]: r for r in cur.fetchall()}
    if len(rec) != len(set(ids)):
        raise _erro(422, "web.embryo.error.not_recipient")
    return rec


def _donos_validos(cur, ids: set[int]) -> None:
    if not ids:
        return
    cur.execute("SELECT COUNT(*) FROM dono WHERE id = ANY(%s)", (list(ids),))
    if cur.fetchone()[0] != len(ids):
        raise _erro(422, "web.embryo.error.owner")


def _embriao_na_receptora(*, receptora: tuple, estadia_id: int, dono_id: int | None, mae: str, pai: str | None,
                          data_fecundacao: date, data_diagnostico: date, utilizador: str, nota: str) -> str:
    """O embrião fica na receptora como uma "inseminação" com o pai, com a
    data da fecundação (a idade do embrião conta para o DG e o parto), e o
    DG no dia escolhido. Devolve o operation_id."""
    r = registar_inseminacao_completa(
        animal_id_egua=receptora[0],
        estadia_id=estadia_id,
        dono_id=dono_id or receptora[2],
        garanhao_nome=pai,
        data_inseminacao=data_fecundacao,
        registros=[],
        fresco=True,
        criar_tarefa_d1=False,
        observacoes=f"Embrião de {mae} × {pai} — {nota}",
        utilizador=utilizador,
    )
    hoje = date.today()
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo, urgencia, criado_automaticamente, utilizador)
                   VALUES (%s, %s, %s, 'diagnostico_gestacao', %s, %s, FALSE, %s)""",
                (
                    receptora[0], estadia_id, data_diagnostico,
                    f"Diagnóstico de gestação — embrião de {mae} × {pai}"[:500],
                    "amanha" if (data_diagnostico - hoje).days == 1 else "observacao", utilizador[:50],
                ),
            )
        conn.commit()
    return r["operation_id"]


@router.post("/{animal_id:int}/transferencia")
def transferir(animal_id: int, d: TransferenciaIn, user: dict = Depends(get_current_user)):
    hoje = date.today()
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
            receptoras = _receptoras(cur, [e.receptora_id for e in d.embrioes]) if d.embrioes else {}
            _donos_validos(cur, {x.dono_id for x in [*d.embrioes, *d.congelados] if x.dono_id})
            if d.congelados:
                cur.execute("SELECT COUNT(*) FROM contentores WHERE id = ANY(%s) AND ativo = TRUE", (list({c.contentor_id for c in d.congelados}),))
                if cur.fetchone()[0] != len({c.contentor_id for c in d.congelados}):
                    raise _erro(422, "web.embryo.error.container")
            # Cada congelado tem de ter dono (o escolhido, ou o da dadora).
            if not dadora["dono_id"] and any(not c.dono_id for c in d.congelados):
                raise _erro(422, "web.embryo.error.owner")
            # A entrada de cada receptora (abre-se uma visita se não tiver).
            entradas = {
                e.receptora_id: _entrada_receptora(cur, e.receptora_id, receptoras[e.receptora_id][2] or dadora["dono_id"], user["username"])
                for e in d.embrioes
            }
        conn.commit()

    data_fecundacao = date.fromisoformat(ins["data"])
    ops = {
        e.receptora_id: _embriao_na_receptora(
            receptora=receptoras[e.receptora_id], estadia_id=entradas[e.receptora_id],
            dono_id=e.dono_id or dadora["dono_id"], mae=dadora["nome"], pai=ins["garanhao"],
            data_fecundacao=data_fecundacao, data_diagnostico=e.data_diagnostico, utilizador=user["username"],
            nota=f"transferido a {hoje:%d/%m/%Y}",
        )
        for e in d.embrioes
    }

    transferido = bool(d.embrioes)
    with get_connection() as conn:
        with conn.cursor() as cur:
            primeira = None
            for n, e in enumerate(d.embrioes or [None]):
                cur.execute(
                    """INSERT INTO transferencias_embriao (dadora_id, garanhao, animal_id_garanhao, operation_id_dadora,
                           data_transferencia, transferido, receptora_id, operation_id_receptora, data_diagnostico,
                           embrioes_congelados, dono_id, utilizador)
                       VALUES (%s, %s, %s, %s::uuid, %s, %s, %s, %s::uuid, %s, %s, %s, %s) RETURNING id""",
                    (
                        animal_id, ins["garanhao"], ins["animal_id_garanhao"], ins["ref"], hoje, transferido,
                        e and e.receptora_id, e and ops[e.receptora_id], e and e.data_diagnostico,
                        # Os congelados contam-se uma vez (na primeira linha).
                        len(d.congelados) if n == 0 else 0,
                        e and (e.dono_id or dadora["dono_id"]), user["username"][:50],
                    ),
                )
                tid = cur.fetchone()[0]
                primeira = primeira or tid
                if e is not None:
                    cur.execute("UPDATE inseminacoes SET transferencia_id = %s WHERE operation_id = %s::uuid", (tid, ops[e.receptora_id]))
            # Os congelados: cada um no seu lugar do contentor, com o seu dono.
            for c in d.congelados:
                cur.execute(
                    """INSERT INTO embrioes (dadora_id, garanhao, animal_id_garanhao, dono_id, data_fecundacao, data_congelacao,
                           contentor_id, canister, andar, transferencia_id, criado_por)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (
                        animal_id, ins["garanhao"], ins["animal_id_garanhao"], c.dono_id or dadora["dono_id"], data_fecundacao, hoje,
                        c.contentor_id, c.canister, c.andar, primeira, user["username"][:50],
                    ),
                )
            # A dadora: a transferência fica feita (ou sem embrião), a
            # inseminação fecha (o embrião saiu) e falta a próxima consulta.
            nota = "Embrião transferido" if transferido else "Embriões congelados" if d.congelados else "Sem embrião"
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
    return {"ok": True, "transferidos": len(d.embrioes), "congelados": len(d.congelados)}


# ── Embriões congelados ───────────────────────────────────────────────────

COLS_EMBRIAO = """
    SELECT b.id, b.dadora_id, m.nome, b.garanhao, b.dono_id, o.nome, b.data_fecundacao, b.data_congelacao,
           b.contentor_id, c.codigo, b.canister, b.andar, b.estado, r.nome, b.data_inovulacao
    FROM embrioes b
    JOIN animais m ON m.id = b.dadora_id
    LEFT JOIN dono o ON o.id = b.dono_id
    LEFT JOIN contentores c ON c.id = b.contentor_id
    LEFT JOIN animais r ON r.id = b.receptora_id
"""
CHAVES_EMBRIAO = ["id", "dadora_id", "mae", "pai", "dono_id", "proprietario", "data_fecundacao", "data_congelacao",
                  "contentor_id", "contentor", "canister", "andar", "estado", "receptora", "data_inovulacao"]


def _embriao_dict(r) -> dict:
    x = dict(zip(CHAVES_EMBRIAO, r))
    for k in ("data_fecundacao", "data_congelacao", "data_inovulacao"):
        x[k] = x[k].isoformat() if x[k] else None
    return x


def listar_embrioes(where: str = "TRUE", params: tuple = ()) -> list[dict]:
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(f"{COLS_EMBRIAO} WHERE {where} ORDER BY b.data_congelacao DESC, b.id DESC", params)
            return [_embriao_dict(r) for r in cur.fetchall()]


embrioes_router = APIRouter(prefix="/api/embrioes", tags=["embrioes"])


@embrioes_router.get("")
def embrioes(todos: bool = False, _user: dict = Depends(get_current_user)):
    """Embriões congelados (separador Embriões do Stock); `todos` inclui os já inovulados."""
    return listar_embrioes() if todos else listar_embrioes("b.estado = 'congelado'")


class InovulacaoIn(BaseModel):
    embriao_id: int
    data_diagnostico: date
    dono_id: int | None = None


@router.post("/{receptora_id:int}/inovulacao")
def inovular(receptora_id: int, d: InovulacaoIn, user: dict = Depends(get_current_user)):
    """Inovulação na receptora com um embrião congelado: o embrião sai do
    contentor e segue como uma transferência (DG no dia escolhido)."""
    hoje = date.today()
    if d.data_diagnostico <= hoje:
        raise _erro(422, "web.next_visit.error.future")
    with get_connection() as conn:
        with conn.cursor() as cur:
            receptora = _receptoras(cur, [receptora_id])[receptora_id]
            cur.execute(f"{COLS_EMBRIAO} WHERE b.id = %s FOR UPDATE OF b", (d.embriao_id,))
            row = cur.fetchone()
            if not row:
                raise _erro(404, "web.embryo.error.not_found")
            emb = _embriao_dict(row)
            if emb["estado"] != "congelado":
                raise _erro(409, "web.embryo.error.used")
            _donos_validos(cur, {d.dono_id} if d.dono_id else set())
            estadia_id = _entrada_receptora(cur, receptora_id, receptora[2] or emb["dono_id"], user["username"])
            # Reservado já (dois pedidos ao mesmo tempo não usam o mesmo embrião).
            cur.execute("UPDATE embrioes SET estado = 'inovulado', receptora_id = %s, data_inovulacao = %s WHERE id = %s",
                        (receptora_id, hoje, d.embriao_id))
        conn.commit()
    # Idade do embrião quando congelou: na receptora conta como se fecundado
    # há essa idade (o DG e o parto acertam pela idade do embrião).
    idade = date.fromisoformat(emb["data_congelacao"]) - date.fromisoformat(emb["data_fecundacao"])
    dono = d.dono_id or emb["dono_id"]
    op = _embriao_na_receptora(
        receptora=receptora, estadia_id=estadia_id, dono_id=dono, mae=emb["mae"], pai=emb["pai"],
        data_fecundacao=hoje - idade, data_diagnostico=d.data_diagnostico, utilizador=user["username"],
        nota=f"inovulação (congelado) a {hoje:%d/%m/%Y}",
    )
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO transferencias_embriao (dadora_id, garanhao, data_transferencia, transferido, receptora_id,
                       operation_id_receptora, data_diagnostico, dono_id, embriao_id, utilizador)
                   VALUES (%s, %s, %s, TRUE, %s, %s::uuid, %s, %s, %s, %s) RETURNING id""",
                (emb["dadora_id"], emb["pai"], hoje, receptora_id, op, d.data_diagnostico, dono, d.embriao_id, user["username"][:50]),
            )
            tid = cur.fetchone()[0]
            cur.execute("UPDATE inseminacoes SET transferencia_id = %s WHERE operation_id = %s::uuid", (tid, op))
            cur.execute("UPDATE embrioes SET operation_id_receptora = %s::uuid WHERE id = %s", (op, d.embriao_id))
        conn.commit()
    return {"ok": True}
