"""Registo clínico das éguas (novo "Registo de hoje") — desenho com ovário
esquerdo/direito, útero e cérvix, mais diagnóstico de gestação (DG) e
tratamento (TX). Desenhado pelo utilizador em folhas (out. 2026).

Fica na tabela `registo_clinico` (conteúdo em JSONB). Os registos antigos
de `diario_clinico` continuam a aparecer no histórico, só de leitura.

Ao gravar um registo novo:
- conclui as tarefas de hoje da égua (como o registo antigo);
- DG positivo/negativo regista o resultado da inseminação pendente
  (a mesma função dos botões +/− do historial);
- "Marcar TX" cria tarefas de tratamento nos dias seguintes; a indução
  fica como tarefa no dia marcado;
- "!" (prioritário) passa a próxima tarefa da égua a urgente;
- antibióticos/infusões escritos à mão ficam guardados para a próxima vez.
"""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator, model_validator

from backend.deps import get_current_user
from backend.serial import valor
from modules.db import dia_de_hoje, get_connection
from backend.routers.consultas import gravou_consulta
from modules.pages.animal_page import _carregar_animal, _concluir_tarefas_animal_hoje, _obter_estadia_activa
from modules.repositories.audit_repo import auditar_apagadas
from modules.repositories.insemination_repo import DIAS_MIN_DG, InseminacaoError, registar_diagnostico, registar_resultado

router = APIRouter(prefix="/api/animais", tags=["registo_clinico"])

HORAS = ("8h", "10h", "12h", "14h", "16h")
ANTIBIOTICOS = ("Genta", "Genta + Peni", "Ceftiofur", "Marbofloxacina")
# Produtos da lavagem (pode usar-se mais do que um; "outro" fica na lista).
LAVAGENS = ("Betadine", "Vinagre", "DMSO")
EDEMA = ("0", "+", "++", "+++", "++++")
LIQUIDO = ("0", "<2 cm", "+", "++", "+++")
CERVIX = ("1 · fechado", "2 · intermédio", "3 · aberto")
# Tarefas de hoje que obrigam a responder no registo (o registo fecha-as).
TAREFAS_OVULACAO = ("verificar_ovulacao",)
# Receptora induzida: a ovulação verifica-se 48 h depois (não se insemina).
HORAS_VER_OVULACAO_RECEPTORA = 48
TAREFAS_DG = ("diagnostico_gestacao", "confirmacao_gestacao", "segunda_confirmacao")
# PG numa égua inseminada há menos disto (e ainda sem DG) pede confirmação.
DIAS_PG_INSEMINADA = 45


def _erro(http_status: int, chave: str, **params):
    return HTTPException(http_status, {"code": chave, "params": params})


def _texto(v):
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


# ── Modelos (a mesma forma que o ecrã usa) ────────────────────────────────

class Foliculo(BaseModel):
    tamanho: int | None = Field(default=None, ge=9, le=61)  # 9 = "<10", 61 = ">60"
    achados: list[Literal["NS", "OV", "FH", "MF", "CL"]] = []

    @model_validator(mode="after")
    def _tamanho_obrigatorio(self):
        # Com alguma opção marcada (NS, OV, FH, MF, CL) o tamanho é opcional.
        if self.tamanho is None and not self.achados:
            raise ValueError("tamanho ou uma opção (NS, OV, FH, MF, CL) obrigatório")
        return self


class Ovario(BaseModel):
    foliculos: list[Foliculo] = []
    comentario: str | None = None

    @field_validator("comentario", mode="before")
    @classmethod
    def _limpar(cls, v):
        return _texto(v)


class Utero(BaseModel):
    edema: int = Field(ge=0, le=len(EDEMA) - 1)
    liquido: int = Field(ge=0, le=len(LIQUIDO) - 1)
    comentario: str | None = None

    @field_validator("comentario", mode="before")
    @classmethod
    def _limpar(cls, v):
        return _texto(v)


class Cervix(BaseModel):
    grau: int = Field(ge=1, le=3)
    comentario: str | None = None

    @field_validator("comentario", mode="before")
    @classmethod
    def _limpar(cls, v):
        return _texto(v)


class Ocitocina(BaseModel):
    vezes: int = Field(ge=1, le=4)
    hora: Literal["8h", "10h", "12h", "14h", "16h"]


class Infusao(BaseModel):
    ab: list[str] = []
    abOutro: str | None = None
    mucolitico: bool = False
    outro: str | None = None

    @field_validator("abOutro", "outro", mode="before")
    @classmethod
    def _limpar(cls, v):
        return _texto(v)


class Inducao(BaseModel):
    data: datetime
    produto: str | None = None

    @field_validator("produto", mode="before")
    @classmethod
    def _limpar(cls, v):
        return _texto(v)


class Marcar(BaseModel):
    dias: Literal["1", "2", "3", "agenda"]
    data: date | None = None  # quando dias = "agenda"


class Tratamento(BaseModel):
    ocitocina: Ocitocina | None = None
    pg: int = Field(default=0, ge=0, le=4)
    p4: bool = False
    infusao: Infusao | None = None
    zaragatoa: bool = False
    # Já não se escolhe 1×–4× (fica 1); registos antigos podem ter mais.
    lavagem: int = Field(default=0, ge=0, le=4)
    lavagem_produtos: list[str] = Field(default_factory=list, max_length=10)
    lavagem_outro: str | None = Field(default=None, max_length=80)
    inducao: Inducao | None = None
    # Tratamento sistémico: o que se usa (texto; fica na lista para a próxima vez).
    sistemico: str | None = Field(default=None, max_length=200)
    marcar: Marcar | None = None

    @field_validator("sistemico", "lavagem_outro", mode="before")
    @classmethod
    def _limpar_sistemico(cls, v):
        return _texto(v)


SimNao = Literal["sim", "nao", "nao_avaliado"]


class Ovulacao(BaseModel):
    """Exame de confirmação de ovulação (D+1): "não avaliado" é diferente
    de "não"."""
    ovulacao: SimNao
    fh: SimNao  # folículo hemorrágico anovulatório


class Dados(BaseModel):
    OE: Ovario | None = None
    OD: Ovario | None = None
    UT: Utero | None = None
    CER: Cervix | None = None
    TX: Tratamento | None = None
    OVU: Ovulacao | None = None
    DG: Literal["Positivo", "Negativo", "Inconclusivo", "Sem exame"] | None = None


class RegistoIn(BaseModel):
    data_registo: datetime
    dados: Dados
    prioritario: bool = False
    # PG numa égua gestante/inseminada: só depois de confirmar no ecrã.
    confirmar_pg: bool = False


# ── Textos curtos (tarefas e histórico) ───────────────────────────────────

def _mm(n: int) -> str:
    return "<10" if n <= 9 else ">60" if n >= 61 else str(n)


def resumo_tx(t: Tratamento) -> str:
    inf = t.infusao
    partes = [
        # "N×" só nos registos antigos com mais de uma vez.
        t.ocitocina and f"Ocitocina {f'{t.ocitocina.vezes}× ' if t.ocitocina.vezes > 1 else ''}{t.ocitocina.hora}",
        t.pg and ("PG" if t.pg == 1 else f"PG {t.pg}×"),
        t.p4 and "P4",
        inf and "Infusão " + " + ".join(x for x in [*inf.ab, inf.abOutro, "Mucolítico" if inf.mucolitico else None, inf.outro] if x),
        t.zaragatoa and "Zaragatoa",
        t.lavagem and " ".join(
            x for x in ["Lavagem", t.lavagem > 1 and f"{t.lavagem}×", " + ".join(x for x in [*t.lavagem_produtos, t.lavagem_outro] if x)] if x
        ),
        t.inducao and f"Indução {t.inducao.produto + ' ' if t.inducao.produto else ''}{t.inducao.data:%d/%m %H:%M}",
        t.sistemico and f"Sistémico {t.sistemico}",
    ]
    return " · ".join(p for p in partes if p)


# ── Leitura ───────────────────────────────────────────────────────────────

def _egua(animal_id: int) -> dict:
    a = _carregar_animal(animal_id)
    if not a:
        raise _erro(404, "web.animal.error.not_found")
    # O diário clínico é só para éguas e receptoras.
    if a["tipo"] == "garanhao":
        raise _erro(409, "web.animal.error.no_diary_stallion")
    return a


def _contexto(animal_id: int, a: dict) -> dict:
    """Cliente, local (box da estadia aberta) e garanhão (da estadia de inseminação)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT nome FROM dono WHERE id = %s", (a.get("dono_id"),))
            dono = cur.fetchone()
            cur.execute(
                """
                SELECT al.nome, e.garanhao FROM estadias e
                LEFT JOIN alojamentos al ON al.id = e.alojamento_id
                WHERE e.animal_id = %s AND e.data_saida IS NULL
                ORDER BY e.data_entrada DESC, e.id DESC LIMIT 1
                """,
                (animal_id,),
            )
            est = cur.fetchone()
    return {"cliente": dono[0] if dono else None, "local": est[0] if est else None, "garanhao": est[1] if est else None}


def _novos(animal_id: int, limite: int = 10) -> list[dict]:
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, data_registo, dados, prioritario, utilizador FROM registo_clinico
                WHERE animal_id = %s ORDER BY data_registo DESC, id DESC LIMIT %s
                """,
                (animal_id, limite),
            )
            rows = cur.fetchall()
    return [
        {"id": r[0], "data_registo": valor(r[1]), "dados": r[2] or {}, "prioritario": r[3], "utilizador": r[4], "antigo": False}
        for r in rows
    ]


def _inseminacoes(animal_id: int, limite: int = 10) -> list[dict]:
    """Inseminações da égua (uma por operação), no formato do historial:
    aparecem no Diário clínico entre os exames, com os dados da inseminação
    (só leitura; corrigem-se na Atividade)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT i.operation_id::text, MIN(i.data_inseminacao), MIN(i.hora_inseminacao),
                       MIN(COALESCE(g.nome, i.garanhao)), BOOL_OR(COALESCE(i.fresco, FALSE)),
                       SUM(COALESCE(i.palhetas_gastas, 0)), MIN(i.utilizador), MIN(COALESCE(i.resultado, 'pendente')), MIN(i.id),
                       MIN(NULLIF(TRIM(i.observacoes), '')), MIN(i.data_resultado),
                       MIN(COALESCE(m.nome, te.mae_nome)), MIN(te.estagio), MIN(te.grau)
                FROM inseminacoes i LEFT JOIN animais g ON g.id = i.animal_id_garanhao
                LEFT JOIN transferencias_embriao te ON te.id = i.transferencia_id
                LEFT JOIN animais m ON m.id = te.dadora_id
                WHERE i.animal_id_egua = %s AND i.operation_id IS NOT NULL
                GROUP BY i.operation_id
                ORDER BY MIN(i.data_inseminacao) DESC LIMIT %s
                """,
                (animal_id, limite),
            )
            rows = cur.fetchall()
            ops = [r[0] for r in rows]
            # Lotes usados em cada inseminação (congelado): quantas palhetas e de onde.
            cur.execute(
                """
                SELECT i.operation_id::text, i.estoque_id, i.palhetas_gastas, e.data_embriovet, d.nome, c.codigo, e.canister, e.andar
                FROM inseminacoes i
                LEFT JOIN estoque_dono e ON e.id = i.estoque_id
                LEFT JOIN dono d ON d.id = e.dono_id
                LEFT JOIN contentores c ON c.id = e.contentor_id
                WHERE i.operation_id::text = ANY(%s) AND i.estoque_id IS NOT NULL
                ORDER BY i.id
                """,
                (ops,),
            )
            lotes: dict[str, list] = {}
            for op, lote, palhetas, prod, dono, cont, can, andar in cur.fetchall():
                lotes.setdefault(op, []).append({
                    "lote": lote, "palhetas": int(palhetas or 0), "producao": prod, "dono": dono,
                    "local": f"{cont} · C{can} · A{andar}" if cont else None,
                })
    out = []
    for op, dia, hora, garanhao, fresco, palhetas, utilizador, resultado, iid, obs, data_res, mae, estagio, grau in rows:
        quando = f"{dia.isoformat()}T{hora.strftime('%H:%M:%S') if hora else '00:00:00'}"
        out.append({
            "id": iid, "data_registo": quando, "dados": {}, "prioritario": False, "utilizador": utilizador, "antigo": False,
            "inseminacao": {
                "ref": op, "garanhao": garanhao, "fresco": bool(fresco), "palhetas": int(palhetas or 0),
                "resultado": resultado, "data_resultado": data_res.isoformat() if data_res else None,
                "observacoes": obs, "lotes": lotes.get(op, []),
                # Receptora: embrião transferido (a mãe; o pai é o garanhão).
                "embriao_mae": mae, "embriao_estagio": estagio, "embriao_grau": grau,
            },
        })
    return out


def _transferencias(animal_id: int, limite: int = 10) -> list[dict]:
    """Transferências de embrião da dadora (uma por lavado): para que
    receptora foi cada embrião (dia do DG e resultado), ou sem embrião, e os
    congelados — no Diário clínico entre os exames (só leitura)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT MIN(t.id), MIN(t.criado_em), MIN(t.utilizador), MIN(t.garanhao), BOOL_OR(t.transferido),
                       SUM(t.embrioes_congelados),
                       COALESCE(JSON_AGG(JSON_BUILD_OBJECT(
                           'nome', r.nome, 'data_diagnostico', t.data_diagnostico, 'estagio', t.estagio, 'grau', t.grau,
                           'resultado', (SELECT MIN(COALESCE(i.resultado, 'pendente')) FROM inseminacoes i
                                          WHERE i.operation_id = t.operation_id_receptora)
                       ) ORDER BY t.id) FILTER (WHERE t.receptora_id IS NOT NULL), '[]')
                FROM transferencias_embriao t LEFT JOIN animais r ON r.id = t.receptora_id
                WHERE t.dadora_id = %s
                GROUP BY t.operation_id_dadora, t.data_transferencia
                ORDER BY MIN(t.criado_em) DESC LIMIT %s
                """,
                (animal_id, limite),
            )
            rows = cur.fetchall()
    return [
        {
            "id": tid, "data_registo": quando.replace(tzinfo=None).isoformat(timespec="seconds"), "dados": {}, "prioritario": False,
            "utilizador": utilizador, "antigo": False,
            "transferencia": {"garanhao": garanhao, "transferido": feito, "congelados": int(congelados or 0), "receptoras": receptoras},
        }
        for tid, quando, utilizador, garanhao, feito, congelados, receptoras in rows
    ]


def _tratamentos_feitos(animal_id: int, limite: int = 10) -> list[dict]:
    """Tratamentos marcados confirmados no Trabalho diário (quem fez e a
    observação) — no Diário clínico entre os exames (só leitura)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, COALESCE(concluida_em, data_conclusao::timestamp), concluida_por, tipo, motivo, observacoes_conclusao
                FROM trabalho_diario
                WHERE animal_id = %s AND tipo IN ('tratamento', 'induzir') AND concluida AND NOT COALESCE(cancelada, FALSE)
                  AND concluida_em IS NOT NULL
                ORDER BY concluida_em DESC LIMIT %s
                """,
                (animal_id, limite),
            )
            rows = cur.fetchall()
    return [
        {
            "id": tid, "data_registo": quando.isoformat(timespec="seconds"), "dados": {}, "prioritario": False,
            "utilizador": por, "antigo": False,
            "tratamento": {"texto": (motivo or "").removeprefix("Tratamento: ") or tipo, "observacoes": obs},
        }
        for tid, quando, por, tipo, motivo, obs in rows
    ]


def _antigos(animal_id: int, limite: int = 10) -> list[dict]:
    """Registos do diário antigo, convertidos para o mesmo formato (só leitura)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, data_registo, foliculo_mm, edema_grau, fluido_uterino, tratamentos, observacoes, utilizador, created_at
                FROM diario_clinico WHERE animal_id = %s ORDER BY data_registo DESC, id DESC LIMIT %s
                """,
                (animal_id, limite),
            )
            rows = cur.fetchall()
    lista = []
    for rid, dia, fol, edema, fluido, trat, obs, utilizador, criado in rows:
        quando = datetime.combine(dia, (criado or datetime.min).time()) if dia else criado
        lista.append(
            {
                "id": rid,
                "data_registo": valor(quando),
                "utilizador": utilizador,
                "prioritario": False,
                "antigo": True,
                # O registo antigo não diz o ovário: o folículo vai num texto à parte.
                "texto": " · ".join(
                    x for x in [
                        fol and f"Folículo {fol} mm",
                        edema is not None and f"Edema {edema}",
                        fluido and "Fluido uterino",
                        trat and f"TX: {trat}",
                        obs,
                    ] if x
                ),
                "dados": {},
            }
        )
    return lista


@router.get("/{animal_id:int}/registos")
def listar(animal_id: int, todos: bool = False, _user: dict = Depends(get_current_user)):
    a = _egua(animal_id)
    # Por omissão os últimos 10; `todos` traz o historial inteiro (rever os
    # exames à volta de uma inseminação antiga).
    n = 5000 if todos else 10
    # As inseminações entram na mesma cronologia que os exames.
    historico = sorted(
        _novos(animal_id, n) + _antigos(animal_id, n) + _inseminacoes(animal_id, n) + _transferencias(animal_id, n)
        + _tratamentos_feitos(animal_id, n),
        key=lambda r: r["data_registo"] or "",
        reverse=True,
    )[:n]
    tratamentos = [
        {"data_registo": r["data_registo"], "texto": resumo_tx(Tratamento(**r["dados"]["TX"]))}
        for r in _novos(animal_id, 30)
        if r["dados"].get("TX")
    ][:5]
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT categoria, valor FROM opcoes_clinicas ORDER BY LOWER(valor)")
            extra = cur.fetchall()
    return {
        **_contexto(animal_id, a),
        "estadia_ativa": _obter_estadia_activa(animal_id) is not None,
        "historico": historico,
        "pede": _pede(animal_id),
        "tratamentos_anteriores": tratamentos,
        "antibioticos": [*ANTIBIOTICOS, *(v for c, v in extra if c == "antibiotico" and v not in ANTIBIOTICOS)],
        "infusoes": [v for c, v in extra if c == "infusao"],
        "sistemicos": [v for c, v in extra if c == "sistemico"],
        "lavagens": [*LAVAGENS, *(v for c, v in extra if c == "lavagem" and v not in LAVAGENS)],
    }


def _ovulou(dados) -> bool:
    """Houve ovulação neste exame: OV num folículo (ou o antigo OVU "sim")."""
    ovarios = (o for o in (dados.OE, dados.OD) if o)
    return any("OV" in f.achados for o in ovarios for f in o.foliculos) or bool(dados.OVU and dados.OVU.ovulacao == "sim")


def _pede(animal_id: int) -> dict:
    """O que o registo de hoje tem de dizer, pelas tarefas por fazer hoje:
    a ovulação (tarefa D+1) e/ou o diagnóstico de gestação. Assim "não
    avaliado"/"sem exame" fica escrito, em vez de ficar em branco."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            # A ovulação também se a tarefa D+1 ficou em atraso (o registo
            # fecha-a); o DG só no dia (fecha com o resultado).
            cur.execute(
                """
                SELECT DISTINCT tipo FROM trabalho_diario
                WHERE animal_id = %s AND concluida = FALSE
                  AND (data_tarefa = equicore_hoje() OR (data_tarefa < equicore_hoje() AND tipo = ANY(%s)))
                """,
                (animal_id, list(TAREFAS_OVULACAO)),
            )
            tipos = {r[0] for r in cur.fetchall()}
    return {"ovulacao": bool(tipos & set(TAREFAS_OVULACAO)), "dg": bool(tipos & set(TAREFAS_DG))}


# ── Gravar ────────────────────────────────────────────────────────────────

def _guardar_opcoes(cur, t: Tratamento | None):
    """"Outro" antibiótico / outras infusões / o sistémico ficam na lista para a próxima vez."""
    if not t:
        return
    inf = t.infusao
    for categoria, v in (("antibiotico", inf and inf.abOutro), ("infusao", inf and inf.outro), ("sistemico", t.sistemico),
                         ("lavagem", t.lavagem_outro)):
        if v:
            cur.execute(
                """
                INSERT INTO opcoes_clinicas (categoria, valor) VALUES (%s, %s)
                ON CONFLICT (categoria, LOWER(valor)) DO NOTHING
                """,
                (categoria, v[:80]),
            )


def _urgencia(dia: date) -> str:
    falta = (dia - dia_de_hoje()).days
    return "hoje" if falta <= 0 else "amanha" if falta == 1 else "observacao"


def _tarefa(cur, animal_id: int, estadia_id: int, dia: date, motivo: str, utilizador: str, tipo: str = "tratamento") -> int:
    cur.execute(
        """
        INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo, urgencia, criado_automaticamente, utilizador)
        VALUES (%s, %s, %s, %s, %s, %s, FALSE, %s) RETURNING id
        """,
        # "Inseminar" e "Induzir" são sempre urgentes: têm hora marcada.
        (animal_id, estadia_id, dia, tipo, motivo[:500], "urgente" if tipo in ("inseminar", "induzir") else _urgencia(dia), utilizador[:50]),
    )
    return cur.fetchone()[0]


def _alvo_dg(animal_id: int, dia: date) -> tuple[dict, str] | None:
    """A inseminação a que um DG feito em `dia` pertence (a mais recente
    ainda em aberto) e a etapa. Recusa um DG antes do D+12 (a vesícula
    ainda não se vê: seria de outra inseminação ou um engano)."""
    from backend.routers.animais import _como_data, _etapa, _etapas_feitas, reprodutivo

    ops = [
        r for r in reprodutivo(animal_id)["inseminacoes"]
        # Só inseminações ainda em aberto (pendente ou positiva à espera das
        # confirmações): um DG nunca reescreve uma inseminação já fechada.
        if r["pode_resultado"] and _como_data(r["data_inseminacao"]) <= dia
    ]
    if not ops:
        return None
    alvo = max(ops, key=lambda r: _como_data(r["data_inseminacao"]))
    if (dia - _como_data(alvo["data_inseminacao"])).days < DIAS_MIN_DG:
        raise _erro(422, "web.registo.error.dg_too_early", dias=DIAS_MIN_DG)
    tipo, _ = _etapa(_como_data(alvo["data_inseminacao"]), alvo["resultado"], _etapas_feitas(animal_id).get(alvo["op_key"], ()), dia)
    return alvo, tipo


def _resultado_dg(animal_id: int, dg: str, data_exame: datetime, utilizador: str, registo_id: int, alvo_tipo) -> str | None:
    """Guarda o DG na etapa certa (D+14/D+28/D+45) da inseminação, com a
    data e hora do exame. Positivo/negativo também atualizam o resultado
    da inseminação (tarefas seguintes, como antes)."""
    if not alvo_tipo:
        return "sem_inseminacao"
    alvo, tipo = alvo_tipo
    dia = data_exame.date()
    try:
        registar_diagnostico(
            animal_id=animal_id,
            operation_id=alvo["op_key"],
            tipo_tarefa=tipo,
            resultado={"Positivo": "positivo", "Negativo": "negativo", "Inconclusivo": "inconclusivo"}.get(dg, "sem_exame"),
            data_exame=data_exame,
            utilizador=utilizador,
            registo_clinico_id=registo_id,
        )
        if dg in ("Positivo", "Negativo"):
            registar_resultado(
                operation_id=alvo["op_key"],
                resultado="positivo" if dg == "Positivo" else "negativo",
                tipo_tarefa=tipo,
                data=dia,
                utilizador=utilizador,
            )
    except InseminacaoError as e:
        raise _erro(409, "web.animal.error.result_failed", detalhe=str(e)) from e
    return "registado"


def _dg_no_dia(op_key: str, dia: date) -> bool:
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT 1 FROM diagnosticos_gestacao WHERE operation_id::text = %s AND data_exame::date = %s LIMIT 1",
                (op_key, dia),
            )
            return cur.fetchone() is not None


def _avisar_pg(animal_id: int, dia: date) -> None:
    """A prostaglandina faz luteólise: numa égua gestante (ou inseminada há
    menos de DIAS_PG_INSEMINADA dias, ainda sem DG) pode acabar com a
    gestação. Pede confirmação (409) — o ecrã pergunta e volta a enviar."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT data_inseminacao, COALESCE(resultado, 'pendente') FROM inseminacoes
                   WHERE animal_id_egua = %s AND data_inseminacao <= %s
                   ORDER BY data_inseminacao DESC, id DESC LIMIT 1""",
                (animal_id, dia),
            )
            row = cur.fetchone()
    if not row:
        return
    data_ins, resultado = row
    if resultado == "gestacao_confirmada":
        raise _erro(409, "web.registo.confirm_pg_pregnant", data=data_ins.strftime("%d/%m/%Y"))
    if resultado == "pendente" and (dia - data_ins).days < DIAS_PG_INSEMINADA:
        raise _erro(409, "web.registo.confirm_pg_inseminated", data=data_ins.strftime("%d/%m/%Y"))


@router.post("/{animal_id:int}/registos", status_code=201)
def criar(animal_id: int, d: RegistoIn, user: dict = Depends(get_current_user)):
    receptora = _egua(animal_id)["tipo"] == "receptora"
    estadia_id = _obter_estadia_activa(animal_id)
    if estadia_id is None:
        raise _erro(409, "web.animal.error.no_active_stay")
    dados = d.dados
    if not any([dados.OE, dados.OD, dados.UT, dados.CER, dados.TX, dados.OVU, dados.DG]):
        raise _erro(422, "web.registo.error.empty")
    pede = _pede(animal_id)
    # Tarefa D+1 (verificar ovulação): responde-se com os ovários (OV/FH
    # no folículo). Registos antigos traziam o OVU, que ainda se aceita.
    # DG positivo: já não é preciso ver os ovários (a ovulação já passou).
    positivo = dados.DG == "Positivo"
    if pede["ovulacao"] and not positivo and not (dados.OE or dados.OD or dados.OVU):
        raise _erro(422, "web.registo.error.ovulation_required")
    if pede["dg"] and not dados.DG:
        raise _erro(422, "web.registo.error.dg_required")
    if dados.TX and dados.TX.marcar and dados.TX.marcar.dias == "agenda" and not dados.TX.marcar.data:
        raise _erro(422, "web.registo.error.agenda_date")
    # O DG valida-se antes de gravar (não fica um registo gravado com erro).
    alvo_dg = _alvo_dg(animal_id, d.data_registo.date()) if dados.DG else None
    if dados.TX and dados.TX.pg and not d.confirmar_pg and dados.DG != "Negativo":
        _avisar_pg(animal_id, d.data_registo.date())
    # Já havia um DG desta inseminação no mesmo dia (provável duplicado):
    # grava na mesma, mas o ecrã avisa.
    dg_mesmo_dia = bool(alvo_dg) and _dg_no_dia(alvo_dg[0]["op_key"], d.data_registo.date())

    criadas: list[int] = []
    with get_connection() as conn:
        with conn.cursor() as cur:
            try:
                cur.execute(
                    """
                    INSERT INTO registo_clinico (animal_id, estadia_id, data_registo, dados, prioritario, utilizador)
                    VALUES (%s, %s, %s, %s::jsonb, %s, %s) RETURNING id
                    """,
                    (animal_id, estadia_id, d.data_registo, json.dumps(dados.model_dump(mode="json", exclude_none=True)), d.prioritario, user["username"][:50]),
                )
                rid = cur.fetchone()[0]
                # Falta marcar a próxima consulta (ou terminar as consultas).
                gravou_consulta(cur, animal_id)
                _guardar_opcoes(cur, dados.TX)
                t = dados.TX
                if t and t.marcar:
                    # Próxima toma (as mesmas vezes; na ocitocina, as mesmas horas):
                    # uma só tarefa daqui a N dias (intervalo), ou no dia da agenda.
                    motivo = f"Tratamento: {resumo_tx(t.model_copy(update={'inducao': None}))}"
                    dia = t.marcar.data if t.marcar.dias == "agenda" else d.data_registo.date() + timedelta(days=int(t.marcar.dias))
                    criadas.append(_tarefa(cur, animal_id, estadia_id, dia, motivo, user["username"]))
                # Verificar ovulação por fazer e ainda sem ovulação: volta a
                # verificar amanhã, até se marcar OV (é a ovulação que abre
                # o passo seguinte — diagnóstico, transferência ou sem efeito).
                if pede["ovulacao"] and not _ovulou(dados) and not positivo:
                    amanha = dia_de_hoje() + timedelta(days=1)
                    cur.execute(
                        """SELECT 1 FROM trabalho_diario WHERE animal_id = %s AND NOT concluida
                           AND tipo = 'verificar_ovulacao' AND data_tarefa >= %s""",
                        (animal_id, amanha),
                    )
                    if not cur.fetchone():
                        criadas.append(
                            _tarefa(cur, animal_id, estadia_id, amanha, "Verificar ovulação — ainda sem ovulação",
                                    user["username"], tipo="verificar_ovulacao")
                        )
                # Viu-se a ovulação: os "Verificar ovulação" marcados para a frente já não são precisos.
                if _ovulou(dados):
                    cur.execute(
                        """UPDATE trabalho_diario SET concluida = TRUE, data_conclusao = equicore_hoje(), concluida_por = %s,
                                  observacoes_conclusao = 'Ovulação vista'
                           WHERE animal_id = %s AND NOT concluida AND tipo = 'verificar_ovulacao' AND data_tarefa > equicore_hoje()""",
                        (user["username"][:50], animal_id),
                    )
                # Gestante: nenhum "Verificar ovulação" fica por fazer (nem o de hoje / em atraso).
                if positivo:
                    cur.execute(
                        """UPDATE trabalho_diario SET concluida = TRUE, data_conclusao = equicore_hoje(), concluida_por = %s,
                                  observacoes_conclusao = 'DG positivo'
                           WHERE animal_id = %s AND NOT concluida AND tipo = 'verificar_ovulacao'""",
                        (user["username"][:50], animal_id),
                    )
                if t and t.inducao:
                    # Passagem de turno: quem vem a seguir vê no Trabalho
                    # diário que esta égua tem de ser inseminada (a tarefa
                    # fecha-se ao registar a inseminação).
                    produto = f" {t.inducao.produto}" if t.inducao.produto else ""
                    dia_inseminar = (t.inducao.data + timedelta(hours=24)).date()
                    motivo_ins = f"Inseminar — indução{produto} a {t.inducao.data:%d/%m %H:%M}"
                    # Indução marcada para depois (outro dia, ou mais tarde hoje):
                    # no dia aparece "Induzir" no Trabalho diário, com a hora.
                    if t.inducao.data > d.data_registo:
                        criadas.append(
                            _tarefa(
                                cur, animal_id, estadia_id, t.inducao.data.date(),
                                f"Induzir —{produto} às {t.inducao.data:%H:%M}", user["username"], tipo="induzir",
                            )
                        )
                    else:
                        # A indução marcada fez-se agora: fecha o "Induzir".
                        cur.execute(
                            """UPDATE trabalho_diario SET concluida = TRUE, data_conclusao = equicore_hoje(), concluida_por = %s,
                                      observacoes_conclusao = 'Induzida'
                               WHERE animal_id = %s AND concluida = FALSE AND tipo = 'induzir'""",
                            (user["username"][:50], animal_id),
                        )
                    if receptora:
                        # Receptora: a indução sincroniza a ovulação (não se
                        # insemina) — 48 h depois, "Verificar ovulação"
                        # (repete-se até haver OV, que é o D0 dela).
                        dia_ver = (t.inducao.data + timedelta(hours=HORAS_VER_OVULACAO_RECEPTORA)).date()
                        cur.execute(
                            """SELECT 1 FROM trabalho_diario WHERE animal_id = %s AND NOT concluida
                               AND tipo = 'verificar_ovulacao' AND data_tarefa >= %s""",
                            (animal_id, dia_ver),
                        )
                        if not cur.fetchone():
                            criadas.append(
                                _tarefa(cur, animal_id, estadia_id, dia_ver, f"Verificar ovulação — indução{produto}",
                                        user["username"], tipo="verificar_ovulacao")
                            )
                # Um só "Inseminar" por indução: se já havia um (da indução
                # marcada), passa para a nova hora em vez de criar outro.
                if t and t.inducao and not receptora:
                    cur.execute(
                        """UPDATE trabalho_diario SET data_tarefa = %s, motivo = %s
                           WHERE id = (SELECT id FROM trabalho_diario WHERE animal_id = %s AND concluida = FALSE
                                       AND tipo = 'inseminar' AND data_tarefa >= equicore_hoje() ORDER BY id DESC LIMIT 1)
                           RETURNING id""",
                        (dia_inseminar, motivo_ins[:500], animal_id),
                    )
                    if not cur.fetchone():
                        criadas.append(_tarefa(cur, animal_id, estadia_id, dia_inseminar, motivo_ins, user["username"], tipo="inseminar"))
                conn.commit()
            except Exception:
                conn.rollback()
                raise

    concluidas = _concluir_tarefas_animal_hoje(animal_id, user["username"])
    resultado = _resultado_dg(animal_id, dados.DG, d.data_registo, user["username"], rid, alvo_dg) if dados.DG else None
    if d.prioritario:
        # A próxima tarefa por fazer desta égua passa a urgente.
        with get_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE trabalho_diario SET urgencia = 'urgente'
                    WHERE id = (SELECT id FROM trabalho_diario WHERE animal_id = %s AND concluida = FALSE AND data_tarefa >= equicore_hoje()
                                ORDER BY data_tarefa, id LIMIT 1)
                    """,
                    (animal_id,),
                )
            conn.commit()
    return {"id": rid, "tarefas_concluidas": concluidas, "tarefas_criadas": len(criadas), "resultado": resultado,
            "dg_mesmo_dia": dg_mesmo_dia}


def _do_animal(animal_id: int, rid: int):
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM registo_clinico WHERE id = %s AND animal_id = %s", (rid, animal_id))
            if not cur.fetchone():
                raise _erro(404, "web.animal.error.record_not_found")


def _dg_do_registo(cur, rid: int) -> list[str]:
    """Resultados dos diagnósticos de gestação gravados por este registo."""
    cur.execute("SELECT resultado FROM diagnosticos_gestacao WHERE registo_clinico_id = %s", (rid,))
    return [r[0] for r in cur.fetchall()]


@router.put("/{animal_id:int}/registos/{rid:int}")
def editar(animal_id: int, rid: int, d: RegistoIn, _user: dict = Depends(get_current_user)):
    """Corrigir um registo: só os dados (não volta a criar tarefas nem a
    registar resultados — isso acontece uma vez, ao gravar). Por isso, se
    o registo gravou um DG, o DG e o dia do exame não se mudam aqui."""
    _egua(animal_id)
    _do_animal(animal_id, rid)
    with get_connection() as conn:
        with conn.cursor() as cur:
            if _dg_do_registo(cur, rid):
                cur.execute("SELECT data_registo, dados->>'DG' FROM registo_clinico WHERE id = %s", (rid,))
                dia, dg = cur.fetchone()
                if dg != d.dados.DG or dia.date() != d.data_registo.date():
                    raise _erro(409, "web.registo.error.dg_locked")
            cur.execute(
                "UPDATE registo_clinico SET data_registo = %s, dados = %s::jsonb, prioritario = %s, updated_at = NOW() WHERE id = %s",
                (d.data_registo, json.dumps(d.dados.model_dump(mode="json", exclude_none=True)), d.prioritario, rid),
            )
            _guardar_opcoes(cur, d.dados.TX)
        conn.commit()
    return {"ok": True}


@router.delete("/{animal_id:int}/registos/{rid:int}")
def apagar(animal_id: int, rid: int, user: dict = Depends(get_current_user)):
    _do_animal(animal_id, rid)
    with get_connection() as conn:
        with conn.cursor() as cur:
            # Um DG positivo/negativo já mudou o resultado da inseminação e as
            # tarefas seguintes: apagar o registo não desfaz isso.
            if {"positivo", "negativo"} & set(_dg_do_registo(cur, rid)):
                raise _erro(409, "web.registo.error.dg_locked_delete")
            # Fica cópia do registo apagado (e de quem apagou); um DG
            # inconclusivo/sem exame vai com ele.
            auditar_apagadas(cur, "registo_clinico", "id = %s", (rid,), user["username"])
            auditar_apagadas(cur, "diagnosticos_gestacao", "registo_clinico_id = %s", (rid,), user["username"])
            cur.execute("DELETE FROM diagnosticos_gestacao WHERE registo_clinico_id = %s", (rid,))
            cur.execute("DELETE FROM registo_clinico WHERE id = %s", (rid,))
        conn.commit()
    return {"ok": True}
