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

from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.deps import get_current_user
from backend.routers.consultas import gravou_consulta
from backend.routers.estadias import estado_reprodutivo
from modules.db import dia_de_hoje, get_connection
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
    ciclo = dias_receptora([r[0] for r in linhas])
    hoje = dia_de_hoje()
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
            # Dia do ciclo (D0 = ovulação) se ainda sem embrião; TE de D4 a D9.
            "ciclo": ciclo.get(rid),
        })
    return {"dadora": dadora, "receptoras": receptoras}


ESTAGIOS = Literal["morula", "blastocisto_inicial", "blastocisto", "blastocisto_expandido"]


class Embriao(BaseModel):
    receptora_id: int
    data_diagnostico: date
    # De quem é o embrião (por omissão o dono da dadora; pode ser outro).
    dono_id: int | None = None
    estagio: ESTAGIOS | None = None
    grau: int | None = Field(default=None, ge=1, le=4)


class Congelado(BaseModel):
    """Um embrião que se congela: proprietário, lugar no contentor, estágio e grau."""
    dono_id: int | None = None
    contentor_id: int
    canister: int = Field(ge=1, le=10)
    andar: int = Field(ge=1, le=2)
    estagio: ESTAGIOS | None = None
    grau: int | None = Field(default=None, ge=1, le=4)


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
           VALUES ('visita', %s, %s, equicore_hoje(), 'embriao', 'visitante', %s) RETURNING id""",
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
    hoje = dia_de_hoje()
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
    hoje = dia_de_hoje()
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
                           embrioes_congelados, dono_id, estagio, grau, utilizador)
                       VALUES (%s, %s, %s, %s::uuid, %s, %s, %s, %s::uuid, %s, %s, %s, %s, %s, %s) RETURNING id""",
                    (
                        animal_id, ins["garanhao"], ins["animal_id_garanhao"], ins["ref"], hoje, transferido,
                        e and e.receptora_id, e and ops[e.receptora_id], e and e.data_diagnostico,
                        # Os congelados contam-se uma vez (na primeira linha).
                        len(d.congelados) if n == 0 else 0,
                        e and (e.dono_id or dadora["dono_id"]), e and e.estagio, e and e.grau, user["username"][:50],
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
                           data_entrada, contentor_id, canister, andar, estagio, grau, transferencia_id, criado_por)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (
                        animal_id, ins["garanhao"], ins["animal_id_garanhao"], c.dono_id or dadora["dono_id"], data_fecundacao, hoje,
                        hoje, c.contentor_id, c.canister, c.andar, c.estagio, c.grau, primeira, user["username"][:50],
                    ),
                )
            # A dadora: a transferência fica feita (ou sem embrião), a
            # inseminação fecha (o embrião saiu) e falta a próxima consulta.
            nota = "Embrião transferido" if transferido else "Embriões congelados" if d.congelados else "Sem embrião"
            cur.execute(
                """UPDATE trabalho_diario SET concluida = TRUE, data_conclusao = equicore_hoje(), concluida_por = %s,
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
    SELECT b.id, b.dadora_id, COALESCE(m.nome, b.mae_nome), b.garanhao, b.dono_id, o.nome, b.data_fecundacao, b.data_congelacao,
           b.contentor_id, c.codigo, b.canister, b.andar, b.estado, r.nome, b.data_inovulacao,
           b.origem, b.estagio, b.grau, b.dia_embriao, b.data_entrada, b.data_saida, b.saida_destino, b.saida_motivo,
           b.criado_por, b.saida_por
    FROM embrioes b
    LEFT JOIN animais m ON m.id = b.dadora_id
    LEFT JOIN dono o ON o.id = b.dono_id
    LEFT JOIN contentores c ON c.id = b.contentor_id
    LEFT JOIN animais r ON r.id = b.receptora_id
"""
CHAVES_EMBRIAO = ["id", "dadora_id", "mae", "pai", "dono_id", "proprietario", "data_fecundacao", "data_congelacao",
                  "contentor_id", "contentor", "canister", "andar", "estado", "receptora", "data_inovulacao",
                  "origem", "estagio", "grau", "dia_embriao", "data_entrada", "data_saida", "saida_destino", "saida_motivo",
                  "criado_por", "saida_por"]
DATAS_EMBRIAO = ("data_fecundacao", "data_congelacao", "data_inovulacao", "data_entrada", "data_saida")
# Idade do embrião quando não se sabe (recebido sem dia): D8.
IDADE_PADRAO = 8


def _embriao_dict(r) -> dict:
    x = dict(zip(CHAVES_EMBRIAO, r))
    for k in DATAS_EMBRIAO:
        x[k] = x[k].isoformat() if x[k] else None
    return x


def _idade(emb: dict) -> int:
    """Dias do embrião quando congelou: o dia indicado (D6–D9), ou da
    fecundação até à congelação, ou D8."""
    if emb.get("dia_embriao"):
        return int(emb["dia_embriao"])
    if emb.get("data_fecundacao") and emb.get("data_congelacao"):
        return (date.fromisoformat(emb["data_congelacao"]) - date.fromisoformat(emb["data_fecundacao"])).days
    return IDADE_PADRAO


def listar_embrioes(where: str = "TRUE", params: tuple = ()) -> list[dict]:
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(f"{COLS_EMBRIAO} WHERE {where} ORDER BY b.data_entrada DESC NULLS LAST, b.id DESC", params)
            return [_embriao_dict(r) for r in cur.fetchall()]


embrioes_router = APIRouter(prefix="/api/embrioes", tags=["embrioes"])


@embrioes_router.get("")
def embrioes(todos: bool = False, _user: dict = Depends(get_current_user)):
    """Embriões congelados (menu Embriões); `todos` inclui os que já saíram."""
    return listar_embrioes() if todos else listar_embrioes("b.estado = 'congelado'")


class Lugar(BaseModel):
    contentor_id: int
    canister: int = Field(ge=1, le=10)
    andar: int = Field(ge=1, le=2)


class ReceberIn(BaseModel):
    """Embriões que chegam de fora: a mãe e o pai podem não estar na app."""
    dono_id: int
    mae_id: int | None = None
    mae_nome: str | None = Field(default=None, max_length=200)
    pai_nome: str = Field(min_length=1, max_length=200)
    data_congelacao: date
    data_entrada: date | None = None
    origem: str | None = Field(default=None, max_length=200)
    estagio: ESTAGIOS | None = None
    grau: int | None = Field(default=None, ge=1, le=4)
    dia_embriao: int | None = Field(default=None, ge=6, le=9)
    embrioes: list[Lugar] = Field(min_length=1, max_length=50)


@embrioes_router.post("/receber", status_code=201)
def receber(d: ReceberIn, user: dict = Depends(get_current_user)):
    hoje = dia_de_hoje()
    entrada = d.data_entrada or hoje
    mae_nome = (d.mae_nome or "").strip() or None
    pai = d.pai_nome.strip()
    if not d.mae_id and not mae_nome:
        raise _erro(422, "web.embryo.error.mother")
    if not pai:
        raise _erro(422, "web.embryo.error.father")
    if entrada > hoje or d.data_congelacao > entrada:
        raise _erro(422, "web.embryo.error.dates")
    with get_connection() as conn:
        with conn.cursor() as cur:
            _donos_validos(cur, {d.dono_id})
            if d.mae_id:
                cur.execute("SELECT nome FROM animais WHERE id = %s AND tipo IN ('egua', 'receptora')", (d.mae_id,))
                if not cur.fetchone():
                    raise _erro(422, "web.embryo.error.mother")
                mae_nome = None
            cur.execute("SELECT COUNT(*) FROM contentores WHERE id = ANY(%s) AND ativo = TRUE", (list({e.contentor_id for e in d.embrioes}),))
            if cur.fetchone()[0] != len({e.contentor_id for e in d.embrioes}):
                raise _erro(422, "web.embryo.error.container")
            cur.execute("SELECT id FROM animais WHERE tipo = 'garanhao' AND LOWER(nome) = LOWER(%s) LIMIT 1", (pai,))
            g = cur.fetchone()
            fecundacao = d.data_congelacao - timedelta(days=d.dia_embriao) if d.dia_embriao else None
            for e in d.embrioes:
                cur.execute(
                    """INSERT INTO embrioes (dadora_id, mae_nome, garanhao, animal_id_garanhao, dono_id, data_fecundacao, data_congelacao,
                           data_entrada, origem, estagio, grau, dia_embriao, contentor_id, canister, andar, criado_por)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (
                        d.mae_id, mae_nome, pai, g and g[0], d.dono_id, fecundacao, d.data_congelacao, entrada,
                        (d.origem or "").strip() or None, d.estagio, d.grau, d.dia_embriao,
                        e.contentor_id, e.canister, e.andar, user["username"][:50],
                    ),
                )
        conn.commit()
    return {"recebidos": len(d.embrioes)}


class SaidaIn(BaseModel):
    """Enviar/devolver para fora ou descartar (um ou vários embriões)."""
    ids: list[int] = Field(min_length=1, max_length=50)
    tipo: Literal["enviado", "descartado"]
    data: date | None = None
    destino: str | None = Field(default=None, max_length=200)
    motivo: str | None = Field(default=None, max_length=500)


@embrioes_router.post("/saida")
def saida(d: SaidaIn, user: dict = Depends(get_current_user)):
    dia = d.data or dia_de_hoje()
    destino = (d.destino or "").strip() or None
    motivo = (d.motivo or "").strip() or None
    if dia > dia_de_hoje():
        raise _erro(422, "web.embryo.error.dates")
    if d.tipo == "enviado" and not destino:
        raise _erro(422, "web.embryo.error.destination")
    if d.tipo == "descartado" and not motivo:
        raise _erro(422, "web.embryo.error.reason")
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """UPDATE embrioes SET estado = %s, data_saida = %s, saida_destino = %s, saida_motivo = %s, saida_por = %s
                   WHERE id = ANY(%s) AND estado = 'congelado' AND data_entrada <= %s""",
                (d.tipo, dia, destino, motivo, user["username"][:50], d.ids, dia),
            )
            if cur.rowcount != len(set(d.ids)):
                conn.rollback()
                raise _erro(409, "web.embryo.error.used")
        conn.commit()
    return {"ok": True, "n": len(d.ids)}


@embrioes_router.get("/movimentos")
def movimentos(_user: dict = Depends(get_current_user)):
    """Entradas (congelados aqui ou recebidos) e saídas (inovulação, envio,
    descarte) de cada embrião, mais recentes primeiro."""
    out = []
    for e in listar_embrioes():
        base = {"embriao_id": e["id"], "mae": e["mae"], "pai": e["pai"], "proprietario": e["proprietario"],
                "local": f"{e['contentor'] or '—'} · C{e['canister']} · A{e['andar']}"}
        out.append({**base, "data": e["data_entrada"], "tipo": "recebido" if e["origem"] or not e["dadora_id"] else "congelado",
                    "detalhe": e["origem"], "utilizador": e["criado_por"]})
        if e["estado"] == "inovulado":
            out.append({**base, "data": e["data_inovulacao"], "tipo": "inovulado", "detalhe": e["receptora"], "utilizador": None})
        elif e["estado"] in ("enviado", "descartado"):
            out.append({**base, "data": e["data_saida"], "tipo": e["estado"],
                        "detalhe": e["saida_destino"] or e["saida_motivo"], "utilizador": e["saida_por"]})
    return sorted(out, key=lambda x: (x["data"] or "", x["embriao_id"]), reverse=True)


class InovulacaoIn(BaseModel):
    embriao_id: int
    data_diagnostico: date
    dono_id: int | None = None


@router.post("/{receptora_id:int}/inovulacao")
def inovular(receptora_id: int, d: InovulacaoIn, user: dict = Depends(get_current_user)):
    """Inovulação na receptora com um embrião congelado: o embrião sai do
    contentor e segue como uma transferência (DG no dia escolhido)."""
    hoje = dia_de_hoje()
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
    dono = d.dono_id or emb["dono_id"]
    op = _embriao_na_receptora(
        receptora=receptora, estadia_id=estadia_id, dono_id=dono, mae=emb["mae"], pai=emb["pai"],
        data_fecundacao=hoje - timedelta(days=_idade(emb)), data_diagnostico=d.data_diagnostico, utilizador=user["username"],
        nota=f"inovulação (congelado) a {hoje:%d/%m/%Y}",
    )
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO transferencias_embriao (dadora_id, mae_nome, garanhao, data_transferencia, transferido, receptora_id,
                       operation_id_receptora, data_diagnostico, dono_id, embriao_id, estagio, grau, utilizador)
                   VALUES (%s, %s, %s, %s, TRUE, %s, %s::uuid, %s, %s, %s, %s, %s, %s) RETURNING id""",
                (emb["dadora_id"], None if emb["dadora_id"] else emb["mae"], emb["pai"], hoje, receptora_id, op,
                 d.data_diagnostico, dono, d.embriao_id, emb["estagio"], emb["grau"], user["username"][:50]),
            )
            tid = cur.fetchone()[0]
            cur.execute("UPDATE inseminacoes SET transferencia_id = %s WHERE operation_id = %s::uuid", (tid, op))
            cur.execute("UPDATE embrioes SET operation_id_receptora = %s::uuid WHERE id = %s", (op, d.embriao_id))
        conn.commit()
    return {"ok": True}


# ── Dia do ciclo da receptora (D0 = ovulação) ─────────────────────────────
# A receptora serve para TE de D4 a D9. Sem embrião ao D10, a app sugere PG
# (não marca: marca-se no TX ou define-se a próxima consulta). Só se mostra
# até D20 (depois o último D0 já não diz nada).

JANELA_TE = (4, 9)
DIA_SUGERIR_PG = 10
DIA_MAXIMO = 20


def dias_receptora(animal_ids: list[int]) -> dict[int, dict]:
    """Por receptora: dia do ciclo desde a última ovulação (OV), se ainda não
    recebeu embrião nesse ciclo: {"dia", "ovulacao", "janela_te", "sugerir_pg"}."""
    if not animal_ids:
        return {}
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT a.id, MAX(r.data_registo)::date
                FROM animais a JOIN registo_clinico r ON r.animal_id = a.id AND {SQL_OVULOU}
                WHERE a.id = ANY(%s) AND a.tipo = 'receptora'
                GROUP BY a.id
                """,
                (animal_ids,),
            )
            ovul = dict(cur.fetchall())
            cur.execute(
                "SELECT receptora_id, MAX(data_transferencia) FROM transferencias_embriao WHERE receptora_id = ANY(%s) GROUP BY receptora_id",
                (list(ovul),),
            )
            recebeu = dict(cur.fetchall())
    hoje = dia_de_hoje()
    out = {}
    for aid, ov in ovul.items():
        dia = (hoje - ov).days
        if dia > DIA_MAXIMO or (recebeu.get(aid) and recebeu[aid] >= ov):
            continue
        out[aid] = {
            "dia": dia, "ovulacao": ov.isoformat(),
            "janela_te": JANELA_TE[0] <= dia <= JANELA_TE[1], "sugerir_pg": dia >= DIA_SUGERIR_PG,
        }
    return out


def receptoras_sugerir_pg() -> list[dict]:
    """Receptoras sem embrião a partir do D10 (Trabalho diário): sugere-se PG,
    a não ser que já haja um tratamento marcado para a frente."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT a.id, a.nome, d.nome FROM animais a LEFT JOIN dono d ON d.id = a.dono_id
                   WHERE a.tipo = 'receptora' AND a.ativo IS NOT FALSE
                     AND NOT EXISTS (SELECT 1 FROM trabalho_diario t WHERE t.animal_id = a.id AND NOT t.concluida
                                     AND t.tipo = 'tratamento' AND t.data_tarefa >= equicore_hoje())"""
            )
            receptoras = cur.fetchall()
    dias = dias_receptora([r[0] for r in receptoras])
    return sorted(
        ({"animal_id": i, "animal": n, "dono": dn, "dia": dias[i]["dia"]} for i, n, dn in receptoras if dias.get(i, {}).get("sugerir_pg")),
        key=lambda x: -x["dia"],
    )
