"""Estadias e visitas — equivalente a `modules/pages/estadias_page.py`
(e à criação rápida de animal de `modules/components/modal_animal.py`).

Separadores: Internadas agora, Movimentos da semana (entram/saem nos
próximos 7 dias) e Histórico (passagens de um mês). Ações: nova estadia /
visita / externo (com um animal existente ou criando-o na hora, numa só
transação, como o modal da app atual) e registar saída.

As regras da tabela `estadias` (estados 'externo'/'transferido') vêm da
migração 041.
"""

from __future__ import annotations

import calendar
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, field_validator

from backend.deps import get_current_user
from backend.serial import registos
from modules.db import get_connection
from modules.repositories.settings_repo import usar_alojamentos
from modules.pages.estadias_page import _carregar_estadias

from backend.routers.localizacao import preencher_da_morada
router = APIRouter(prefix="/api", tags=["estadias"])

TipoRegisto = Literal["estadia", "visita", "externo"]
Motivo = Literal["inseminacao", "colheita", "diagnostico", "tratamento", "embriao"]
TipoAnimal = Literal["egua", "garanhao", "receptora"]
EstadoSaida = Literal["gestante", "alta", "sem_resultado", "transferido"]
# Janela de "esta semana": 7 dias, hoje incluído (como a app atual).
JANELA_MOVIMENTOS = 6

COLUNAS = ["id", "animal_id", "animal", "tipo", "animal_tipo", "proprietario", "motivo", "estado",
           "data_entrada", "data_saida", "alojamento_nome", "dias_internado"]


def _erro(http_status: int, chave: str, **params):
    return HTTPException(http_status, {"code": chave, "params": params})


def _texto(v):
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


def _lista(where: str, params: tuple, tipo_animal: TipoAnimal | None) -> list[dict]:
    df = _carregar_estadias(where, params)
    if tipo_animal:
        df = df[df["animal_tipo"] == tipo_animal]
    return registos(df, COLUNAS)


# ── Pesquisa de animais (Estadias e Trabalho diário) ──────────────────────

@router.get("/animais/pesquisa")
def pesquisar_animais(
    q: str = "",
    tipo: TipoAnimal | None = None,
    _user: dict = Depends(get_current_user),
):
    """Por nome, como `search_animal`: só ativos, até 50, com o dono e se
    tem estadia/visita em aberto."""
    sql = """
        SELECT a.id, a.nome, a.tipo, a.dono_id, d.nome AS proprietario,
               (SELECT e.tipo_registo FROM estadias e
                 WHERE e.animal_id = a.id AND e.data_saida IS NULL
                 ORDER BY e.data_entrada DESC, e.id DESC LIMIT 1) AS em_aberto
        FROM animais a
        LEFT JOIN dono d ON d.id = a.dono_id
        WHERE a.ativo = TRUE AND LOWER(a.nome) LIKE LOWER(%s)
    """
    params: list = [f"%{q.strip()}%"]
    if tipo:
        sql += " AND a.tipo = %s"
        params.append(tipo)
    sql += " ORDER BY LOWER(a.nome) LIMIT 50"
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            cols = ["id", "nome", "tipo", "dono_id", "proprietario", "em_aberto"]
            return [dict(zip(cols, r)) for r in cur.fetchall()]


@router.get("/animais/eguas")
def todas_as_eguas(_user: dict = Depends(get_current_user)):
    """Todas as éguas e receptoras ativas (separador Éguas): dono, se está
    na clínica, estado reprodutivo (com a TE / DG marcada), próxima consulta
    por fazer (a mais antiga, em atraso incluída), data e dados do último
    registo (o resumo do exame)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT a.id, a.nome, a.tipo, d.nome AS proprietario,
                       (SELECT e.tipo_registo FROM estadias e
                         WHERE e.animal_id = a.id AND e.data_saida IS NULL
                         ORDER BY e.data_entrada DESC, e.id DESC LIMIT 1) AS em_aberto,
                       (SELECT MAX(r.data_registo) FROM registo_clinico r WHERE r.animal_id = a.id) AS ultimo_registo,
                       (SELECT MIN(t.data_tarefa) FROM trabalho_diario t
                         WHERE t.animal_id = a.id AND NOT t.concluida
                           AND t.tipo IN ('observacao_clinica', 'primeira_observacao', 'verificar_ovulacao')) AS proxima_consulta,
                       (SELECT r.dados FROM registo_clinico r WHERE r.animal_id = a.id
                         ORDER BY r.data_registo DESC, r.id DESC LIMIT 1) AS ultimo_exame
                FROM animais a
                LEFT JOIN dono d ON d.id = a.dono_id
                WHERE a.ativo = TRUE AND a.tipo IN ('egua', 'receptora')
                ORDER BY LOWER(a.nome)
                """
            )
            cols = ["id", "nome", "tipo", "proprietario", "em_aberto", "ultimo_registo", "proxima_consulta", "ultimo_exame"]
            itens = [dict(zip(cols, r)) for r in cur.fetchall()]
    repro = estado_reprodutivo([r["id"] for r in itens])
    from backend.routers.embrioes import dias_receptora

    ciclo = dias_receptora([r["id"] for r in itens if r["tipo"] == "receptora"])
    for r in itens:
        r["ciclo"] = ciclo.get(r["id"])
        r["ultimo_registo"] = r["ultimo_registo"].date().isoformat() if r["ultimo_registo"] else None
        r["proxima_consulta"] = r["proxima_consulta"].isoformat() if r["proxima_consulta"] else None
        r["repro"] = repro.get(r["id"])
    return itens


# ── Listas ────────────────────────────────────────────────────────────────

@router.get("/estadias/internadas")
def internadas(tipo_animal: TipoAnimal | None = None, _user: dict = Depends(get_current_user)):
    total = _lista("e.data_saida IS NULL", (), None)
    itens = [r for r in total if not tipo_animal or r["animal_tipo"] == tipo_animal]
    repro = estado_reprodutivo([r["animal_id"] for r in itens])
    for r in itens:
        r["repro"] = repro.get(r["animal_id"])
    return {"total": len(total), "itens": itens}


def estado_reprodutivo(animal_ids: list[int]) -> dict[int, dict]:
    """Estado da última inseminação de cada égua (resultado, data, último
    DG) — para responder "está gestante?" sem abrir o historial."""
    if not animal_ids:
        return {}
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT DISTINCT ON (i.animal_id_egua)
                       i.animal_id_egua, i.data_inseminacao, COALESCE(i.resultado, 'pendente'),
                       d.etapa, d.resultado, d.data_exame, i.operation_id::text,
                       (SELECT COALESCE(m.nome, t.mae_nome) || ' × ' || t.garanhao FROM transferencias_embriao t
                         LEFT JOIN animais m ON m.id = t.dadora_id WHERE t.id = i.transferencia_id)
                FROM inseminacoes i
                LEFT JOIN LATERAL (
                    SELECT etapa, resultado, data_exame FROM diagnosticos_gestacao g
                    WHERE g.operation_id = i.operation_id ORDER BY data_exame DESC, id DESC LIMIT 1
                ) d ON TRUE
                WHERE i.animal_id_egua = ANY(%s)
                ORDER BY i.animal_id_egua, i.data_inseminacao DESC, i.id DESC
                """,
                (animal_ids,),
            )
            linhas = cur.fetchall()
            # Dadoras: a transferência de embrião da última inseminação (feita ou sem embrião).
            cur.execute(
                """SELECT operation_id_dadora::text, MAX(data_transferencia), BOOL_OR(transferido), MAX(embrioes_congelados)
                   FROM transferencias_embriao WHERE operation_id_dadora::text = ANY(%s) GROUP BY operation_id_dadora""",
                ([r[6] for r in linhas if r[6]],),
            )
            transf = {op: {"data": dia.isoformat(), "transferido": feito, "congelados": cong} for op, dia, feito, cong in cur.fetchall()}
            # O próximo passo marcado no Trabalho diário: transferência (TE) ou diagnóstico (DG).
            cur.execute(
                """SELECT DISTINCT ON (animal_id) animal_id, tipo, data_tarefa FROM trabalho_diario
                   WHERE animal_id = ANY(%s) AND NOT concluida
                     AND tipo IN ('transferencia_embriao', 'diagnostico_gestacao', 'confirmacao_gestacao', 'segunda_confirmacao')
                   ORDER BY animal_id, data_tarefa, id""",
                (animal_ids,),
            )
            marcado = {a: {"tipo": "TE" if tipo == "transferencia_embriao" else "DG", "data": dia.isoformat()} for a, tipo, dia in cur.fetchall()}
            return {
                r[0]: {
                    "data_inseminacao": r[1].isoformat() if r[1] else None,
                    "resultado": r[2],
                    "ultimo_dg": {"etapa": r[3], "resultado": r[4], "data": r[5].isoformat()} if r[3] else None,
                    # Receptora: o embrião (mãe × pai) em vez do sémen.
                    "embriao": r[7],
                    "transferencia": transf.get(r[6]),
                    "marcado": marcado.get(r[0]),
                }
                for r in linhas
            }


@router.get("/estadias/movimentos")
def movimentos(_user: dict = Depends(get_current_user)):
    hoje = date.today()
    fim = hoje + timedelta(days=JANELA_MOVIMENTOS)
    entram = _lista("e.data_entrada BETWEEN %s AND %s", (hoje, fim), None)
    saem = _lista("e.data_saida IS NOT NULL AND e.data_saida BETWEEN %s AND %s", (hoje, fim), None)
    return {
        "inicio": hoje.isoformat(),
        "fim": fim.isoformat(),
        "entram": sorted(entram, key=lambda r: r["data_entrada"] or ""),
        "saem": sorted(saem, key=lambda r: r["data_saida"] or ""),
    }


@router.get("/estadias/historico")
def historico(
    ano: int = Query(ge=2000, le=2100),
    mes: int = Query(ge=1, le=12),
    tipo_animal: TipoAnimal | None = None,
    _user: dict = Depends(get_current_user),
):
    """Todas as passagens que tocam o mês (inclui as já encerradas)."""
    primeiro = date(ano, mes, 1)
    ultimo = date(ano, mes, calendar.monthrange(ano, mes)[1])
    total = _lista("e.data_entrada <= %s AND (e.data_saida IS NULL OR e.data_saida >= %s)", (ultimo, primeiro), None)
    itens = [r for r in total if not tipo_animal or r["animal_tipo"] == tipo_animal]
    return {"total": len(total), "itens": sorted(itens, key=lambda r: r["data_entrada"] or "", reverse=True)}


@router.get("/estadias/opcoes")
def opcoes(_user: dict = Depends(get_current_user)):
    """Donos e alojamentos ativos para o formulário. Os donos vão todos:
    "inativo" diz respeito ao stock de sémen, não a quem traz éguas."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id, nome FROM dono ORDER BY LOWER(nome)")
            donos = [{"id": r[0], "nome": r[1]} for r in cur.fetchall()]
            # Ocupação: estadias abertas em cada alojamento.
            cur.execute(
                """SELECT a.id, a.nome, a.tipo, a.capacidade,
                          (SELECT count(*) FROM estadias e WHERE e.alojamento_id = a.id AND e.data_saida IS NULL)
                   FROM alojamentos a WHERE a.ativo = TRUE ORDER BY a.tipo, LOWER(regexp_replace(a.nome, '\\d+', '', 'g')), NULLIF(regexp_replace(a.nome, '\\D', '', 'g'), '')::bigint NULLS FIRST, a.nome"""
            )
            aloj = [{"id": r[0], "nome": r[1], "tipo": r[2], "capacidade": r[3], "ocupados": r[4]} for r in cur.fetchall()]
    return {"donos": donos, "alojamentos": aloj, "motivos_por_tipo": MOTIVOS_POR_TIPO, "usar_alojamentos": usar_alojamentos()}


# ── Nova estadia / visita / externo ───────────────────────────────────────

class AnimalNovo(BaseModel):
    """Campos da criação rápida de animal (`modal_animal`)."""

    nome: str | None = None
    tipo: TipoAnimal = "egua"
    raca: str | None = None
    pelagem: str | None = None
    data_nascimento: date | None = None
    numero_registo: str | None = None
    chip: str | None = None
    altura: float | None = None
    peso: float | None = None
    pai: str | None = None
    mae: str | None = None
    avo_paterno: str | None = None
    avo_materno: str | None = None

    @field_validator("*", mode="before")
    @classmethod
    def _limpar(cls, v):
        return _texto(v)


class EstadiaIn(BaseModel):
    animal_id: int | None = None
    animal: AnimalNovo | None = None
    tipo_registo: TipoRegisto | None = None  # obrigatório (validado em `criar`)
    motivo: Motivo = "inseminacao"
    dono_id: int | None = None
    data_entrada: date
    alojamento_id: int | None = None
    observacoes: str | None = None
    garanhao: str | None = None  # pedido pelo dono (inseminação)

    @field_validator("observacoes", "garanhao", mode="before")
    @classmethod
    def _limpar(cls, v):
        return _texto(v)


ESTADO_INICIAL = {"estadia": "internado", "visita": "visitante", "externo": "externo"}

# Motivos possíveis por tipo de animal: a égua não faz colheita; a receptora
# só recebe embriões (e pode ter diagnóstico); o garanhão só faz colheita e
# tratamento.
MOTIVOS_POR_TIPO = {
    "egua": ("inseminacao", "diagnostico", "tratamento", "embriao"),
    "receptora": ("embriao", "diagnostico"),
    "garanhao": ("colheita", "tratamento"),
}


def _validar_motivo(tipo_animal: str, motivo: str):
    if motivo not in MOTIVOS_POR_TIPO.get(tipo_animal, ()):
        raise _erro(422, "web.stays.error.reason_not_allowed")


def _lugar_livre(cur, d) -> None:
    """Recusa a entrada num alojamento já cheio (estadias abertas >= capacidade)."""
    if not d.alojamento_id or d.tipo_registo == "externo":
        return
    cur.execute(
        """SELECT a.nome, COALESCE(a.capacidade, 1),
                  (SELECT count(*) FROM estadias e WHERE e.alojamento_id = a.id AND e.data_saida IS NULL)
           FROM alojamentos a WHERE a.id = %s""",
        (d.alojamento_id,),
    )
    row = cur.fetchone()
    if row and row[2] >= row[1]:
        raise _erro(409, "web.stays.error.housing_full", name=row[0])


def _inserir_animal(cur, a: AnimalNovo, dono_id: int, observacoes: str | None) -> int:
    """Cria o animal (formulário "Novo animal"). Só bloqueia o mesmo nome com
    o MESMO dono (como a app atual)."""
    cur.execute("SELECT 1 FROM animais WHERE LOWER(nome) = LOWER(%s) AND dono_id = %s LIMIT 1", (a.nome, dono_id))
    if cur.fetchone():
        raise _erro(409, "web.stays.error.animal_exists", name=a.nome)
    cur.execute(
        """
        INSERT INTO animais (
            nome, tipo, raca, pelagem, data_nascimento, numero_registo, chip,
            altura, peso, dono_id, pai, mae, avo_paterno, avo_materno,
            observacoes, is_receptora, ativo
        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE)
        RETURNING id
        """,
        (
            a.nome, a.tipo, a.raca, a.pelagem, a.data_nascimento, a.numero_registo, a.chip,
            a.altura if a.altura and a.altura > 0 else None,
            a.peso if a.peso and a.peso > 0 else None,
            dono_id, a.pai, a.mae, a.avo_paterno, a.avo_materno,
            observacoes, a.tipo == "receptora",
        ),
    )
    return cur.fetchone()[0]


@router.post("/estadias", status_code=201)
def criar(d: EstadiaIn, user: dict = Depends(get_current_user)):
    if (d.animal_id is None) == (d.animal is None):
        raise _erro(422, "web.stays.error.animal_required")
    if not d.tipo_registo:
        raise _erro(422, "web.stays.error.kind_required")
    if not d.dono_id:
        raise _erro(422, "web.stays.error.owner_required")
    # Clínicas que não usam boxes/paddocks: a estadia não leva alojamento.
    if not usar_alojamentos():
        d.alojamento_id = None
    elif d.tipo_registo == "estadia" and not d.alojamento_id:
        raise _erro(422, "web.stays.error.housing_required")

    with get_connection() as conn:
        with conn.cursor() as cur:
            try:
                if d.animal is not None:
                    a = d.animal
                    if not a.nome:
                        raise _erro(422, "web.stays.error.animal_name_required")
                    _validar_motivo(a.tipo, d.motivo)
                    animal_id = _inserir_animal(cur, a, d.dono_id, d.observacoes)
                else:
                    animal_id = d.animal_id
                    cur.execute("SELECT tipo FROM animais WHERE id = %s", (animal_id,))
                    row = cur.fetchone()
                    if not row:
                        raise _erro(404, "web.stays.error.animal_not_found")
                    _validar_motivo(row[0], d.motivo)
                    # Uma só estadia em aberto por animal (a BD também o impede).
                    cur.execute("SELECT id FROM estadias WHERE animal_id = %s AND data_saida IS NULL LIMIT 1", (animal_id,))
                    if cur.fetchone():
                        raise _erro(409, "web.stays.error.already_open")
                _lugar_livre(cur, d)
                cur.execute(
                    """
                    INSERT INTO estadias (
                        tipo_registo, animal_id, alojamento_id, dono_id, data_entrada, data_saida,
                        motivo, estado, observacoes_entrada, criado_por, garanhao
                    ) VALUES (%s, %s, %s, %s, %s, NULL, %s, %s, %s, %s, %s) RETURNING id
                    """,
                    (
                        d.tipo_registo, animal_id,
                        d.alojamento_id if d.tipo_registo != "externo" else None,
                        d.dono_id, d.data_entrada, d.motivo, ESTADO_INICIAL[d.tipo_registo],
                        d.observacoes, user["username"], d.garanhao if d.motivo == "inseminacao" else None,
                    ),
                )
                estadia_id = cur.fetchone()[0]
                # Externa: a localização começa na morada do proprietário.
                preencher_da_morada(cur, estadia_id)
                conn.commit()
            except Exception:
                conn.rollback()
                raise
    return {"id": estadia_id, "animal_id": animal_id}


# ── Registar saída ────────────────────────────────────────────────────────

class MudarTipoIn(BaseModel):
    tipo_registo: TipoRegisto
    data: date
    alojamento_id: int | None = None


@router.post("/estadias/{estadia_id}/mudar-tipo")
def mudar_tipo(estadia_id: int, d: MudarTipoIn, user: dict = Depends(get_current_user)):
    """Externo ⇄ estadia ⇄ visita na MESMA entrada: o trabalho clínico
    (inseminações, diagnósticos, tarefas) continua igual. A mudança fica em
    `estadias_mudancas` (a Faturação só conta os dias na clínica)."""
    if d.data > date.today():
        raise _erro(422, "web.stays.change.error.future")
    if d.tipo_registo == "externo" or not usar_alojamentos():
        d.alojamento_id = None
    elif d.tipo_registo == "estadia" and not d.alojamento_id:
        raise _erro(422, "web.stays.error.housing_required")
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT tipo_registo, data_entrada, data_saida FROM estadias WHERE id = %s FOR UPDATE", (estadia_id,))
            row = cur.fetchone()
            if not row:
                raise _erro(404, "web.stays.error.not_found")
            atual, entrada, saida = row
            if saida is not None:
                raise _erro(409, "web.stays.error.already_closed")
            if atual == d.tipo_registo:
                raise _erro(422, "web.stays.change.error.same")
            cur.execute("SELECT MAX(data) FROM estadias_mudancas WHERE estadia_id = %s", (estadia_id,))
            ultima = cur.fetchone()[0]
            if d.data < entrada or (ultima and d.data < ultima):
                raise _erro(422, "web.stays.change.error.before", data=max(entrada, ultima or entrada).strftime("%d/%m/%Y"))
            if d.tipo_registo == "externo":
                # Dias depois da mudança já faturados como estadia: anular primeiro.
                cur.execute(
                    "SELECT 1 FROM faturacao_linhas WHERE tipo = 'estadia' AND ref_id = %s AND NOT anulada AND fim > %s LIMIT 1",
                    (estadia_id, d.data),
                )
                if cur.fetchone():
                    raise _erro(409, "web.stays.change.error.billed")
            cur.execute("SELECT 1 FROM estadias WHERE id = %s AND alojamento_id = %s", (estadia_id, d.alojamento_id))
            if not cur.fetchone():
                _lugar_livre(cur, d)
            cur.execute(
                "UPDATE estadias SET tipo_registo = %s, estado = %s, alojamento_id = %s WHERE id = %s",
                (d.tipo_registo, ESTADO_INICIAL[d.tipo_registo], d.alojamento_id, estadia_id),
            )
            preencher_da_morada(cur, estadia_id)
            cur.execute(
                """INSERT INTO estadias_mudancas (estadia_id, data, de, para, alojamento_id, utilizador)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                (estadia_id, d.data, atual, d.tipo_registo, d.alojamento_id, user["username"][:50]),
            )
        conn.commit()
    return {"ok": True}


class SaidaIn(BaseModel):
    data_saida: date
    estado: EstadoSaida
    observacoes: str | None = None
    # Saída antes de registos já feitos, ou com dias já faturados depois:
    # só depois de confirmar no ecrã (a data verdadeira pode ser essa).
    confirmar: bool = False

    @field_validator("observacoes", mode="before")
    @classmethod
    def _limpar(cls, v):
        return _texto(v)


TAREFAS_GESTACAO = ("diagnostico_gestacao", "confirmacao_gestacao", "segunda_confirmacao", "pre_parto", "parto_previsto")


def _ultimo_registo(cur, estadia_id: int) -> date | None:
    """Dia do último exame/diário/inseminação desta estadia: a saída não
    pode ser antes (o DG feito fora, depois da saída, não conta)."""
    cur.execute(
        """
        SELECT GREATEST(
            (SELECT MAX(data_registo::date) FROM registo_clinico WHERE estadia_id = %(e)s),
            (SELECT MAX(data_registo::date) FROM diario_clinico WHERE estadia_id = %(e)s),
            (SELECT MAX(data_inseminacao) FROM inseminacoes WHERE estadia_id = %(e)s))
        """,
        {"e": estadia_id},
    )
    return cur.fetchone()[0]


@router.get("/estadias/{estadia_id}/pendentes")
def pendentes(estadia_id: int, _user: dict = Depends(get_current_user)):
    """O que fica em curso se a égua sair agora (aviso no formulário de saída)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            ultimo = _ultimo_registo(cur, estadia_id)
            cur.execute("SELECT animal_id FROM estadias WHERE id = %s", (estadia_id,))
            row = cur.fetchone()
            cur.execute(
                "SELECT tipo, count(*) FROM trabalho_diario WHERE estadia_id = %s AND concluida = FALSE GROUP BY tipo",
                (estadia_id,),
            )
            tarefas = dict(cur.fetchall())
            cur.execute(
                """SELECT MIN(i.data_inseminacao) FROM inseminacoes i
                   WHERE i.estadia_id = %s AND COALESCE(i.resultado, 'pendente') = 'pendente'
                   GROUP BY COALESCE(i.operation_id::text, i.id::text) ORDER BY 1""",
                (estadia_id,),
            )
            sem_resultado = [r[0].isoformat() for r in cur.fetchall() if r[0]]
    repro = estado_reprodutivo([row[0]]).get(row[0]) if row else None
    return {
        "tarefas": tarefas,
        "inseminacoes_sem_resultado": sem_resultado,
        "ultimo_registo": ultimo.isoformat() if ultimo else None,
        # Para avisar se sair como "alta"/"sem resultado" estando gestante.
        "gestante": bool(repro and repro["resultado"] == "gestacao_confirmada"),
    }


@router.post("/estadias/{estadia_id}/saida")
def registar_saida(estadia_id: int, d: SaidaIn, user: dict = Depends(get_current_user)):
    # "Outro" exige descrição, como na app atual.
    if d.estado == "sem_resultado" and not d.observacoes:
        raise _erro(422, "web.stays.error.exit_notes_required")
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT data_entrada, data_saida FROM estadias WHERE id = %s", (estadia_id,))
            row = cur.fetchone()
            ultimo = _ultimo_registo(cur, estadia_id) if row else None
    if not row:
        raise _erro(404, "web.stays.error.not_found")
    if row[1] is not None:
        raise _erro(409, "web.stays.error.already_closed")
    if d.data_saida < row[0]:
        raise _erro(422, "web.stays.error.exit_before_entry")
    if not d.confirmar:
        # O dono levou a égua sem avisar e a saída é registada depois: a data
        # verdadeira pode ser anterior a exames feitos entretanto, ou a dias
        # já faturados. Não se recusa (ficava internada para sempre e a ser
        # faturada): avisa e pede confirmação.
        with get_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """SELECT COALESCE(SUM(fim - GREATEST(inicio, %s) + 1), 0) FROM faturacao_linhas
                       WHERE tipo = 'estadia' AND ref_id = %s AND NOT anulada AND fim > %s""",
                    (d.data_saida + timedelta(days=1), estadia_id, d.data_saida),
                )
                faturados = int(cur.fetchone()[0])
        depois = ultimo is not None and d.data_saida < ultimo
        if depois or faturados:
            raise _erro(409, "web.stays.confirm_exit", registos=ultimo.strftime("%d/%m/%Y") if depois else "", faturados=faturados)
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE estadias SET data_saida = %s, estado = %s, observacoes_saida = %s WHERE id = %s",
                (d.data_saida, d.estado, d.observacoes, estadia_id),
            )
            # As tarefas por fazer saem com a égua (ficam canceladas), menos
            # as da gestação (diagnósticos e parto), que continuam.
            cur.execute(
                """
                UPDATE trabalho_diario
                SET concluida = TRUE, cancelada = TRUE, data_conclusao = CURRENT_DATE, concluida_por = %s,
                    observacoes_conclusao = 'Saída da estadia'
                WHERE estadia_id = %s AND concluida = FALSE AND tipo <> ALL(%s)
                """,
                (user["username"][:50], estadia_id, list(TAREFAS_GESTACAO)),
            )
            canceladas = cur.rowcount
        conn.commit()
    return {"ok": True, "tarefas_canceladas": canceladas}
