"""Deslocações (km): as voltas de cada veterinário, da clínica aos clientes e
de volta à clínica.

- A volta do dia começa com "Iniciar volta" ou sozinha na primeira paragem.
- Paragem: ao gravar algo numa égua externa (a app manda o ponto GPS e a
  égua; o cliente é o dono), ou "Cheguei a…" (escolhe-se o cliente). Sem GPS
  usa-se o ponto guardado da égua externa. O mesmo cliente seguido conta uma vez.
- "Terminar volta" (ou o dia seguinte) fecha-a: km pela estrada e a parte de
  cada cliente (backend/km.py) — é o que se fatura (Faturação › Deslocações).
"""

from __future__ import annotations

import re
from datetime import date, datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend import km as calculo
from backend.deps import get_current_user, require_nivel
from modules.db import dia_de_hoje, get_connection

router = APIRouter(prefix="/api/voltas", tags=["deslocacoes"])

GESTORES = ("Gestor", "Administrador")


def _erro(http_status: int, chave: str, **params):
    return HTTPException(http_status, {"code": chave, "params": params})


def _clinica(cur) -> tuple[float, float] | None:
    cur.execute("SELECT clinica_lat, clinica_lng FROM app_settings ORDER BY id LIMIT 1")
    r = cur.fetchone()
    return (float(r[0]), float(r[1])) if r and r[0] is not None and r[1] is not None else None


def _ponto_texto(v: str | None) -> tuple[float, float] | None:
    """"41.15, -8.61" → (41.15, -8.61)."""
    m = re.match(r"^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$", v or "")
    return (float(m[1]), float(m[2])) if m else None


# ── Localização da clínica (de onde saem e para onde voltam as voltas) ─────

class Ponto(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


@router.get("/clinica")
def clinica(_user: dict = Depends(get_current_user)):
    with get_connection() as conn:
        with conn.cursor() as cur:
            c = _clinica(cur)
    return {"lat": c[0], "lng": c[1]} if c else None


@router.put("/clinica")
def definir_clinica(d: Ponto, _user: dict = Depends(require_nivel("Gestor"))):
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE app_settings SET clinica_lat = %s, clinica_lng = %s", (d.lat, d.lng))
        conn.commit()
    return {"ok": True}


# ── O que se fez em cada cliente (junta-se sozinho) ───────────────────────

def feito_nos_clientes(cur, utilizador: str, dia: date, donos: list[int]) -> dict[int, list[str]]:
    """Os cavalos de cada cliente em que esta pessoa fez algo neste dia
    (consultas, inseminações, transferências de embrião, tarefas concluídas)."""
    from backend.routers.relatorios import _t

    if not donos:
        return {}
    feito: dict[int, list[str]] = {}

    # Basta o nome do animal (cada um uma vez), não o que se lhe fez.
    def juntar(dono, texto):
        nome = texto.split(" — ")[0]
        lista = feito.setdefault(dono, [])
        if nome not in lista:
            lista.append(nome)

    cur.execute(
        """SELECT a.dono_id, a.nome FROM registo_clinico r JOIN animais a ON a.id = r.animal_id
           WHERE r.data_registo::date = %s AND r.utilizador = %s AND a.dono_id = ANY(%s) ORDER BY r.data_registo""",
        (dia, utilizador, donos),
    )
    for dono, nome in cur.fetchall():
        juntar(dono, f"{nome} — {_t('web.trips.done.consulta')}")
    cur.execute(
        """SELECT a.dono_id, a.nome, MIN(i.garanhao) FROM inseminacoes i JOIN animais a ON a.id = i.animal_id_egua
           WHERE i.data_inseminacao = %s AND i.utilizador = %s AND a.dono_id = ANY(%s) AND i.transferencia_id IS NULL
           GROUP BY a.dono_id, a.nome, i.operation_id ORDER BY MIN(i.id)""",
        (dia, utilizador, donos),
    )
    for dono, nome, garanhao in cur.fetchall():
        juntar(dono, f"{nome} — {_t('web.trips.done.inseminacao')}" + (f" ({garanhao})" if garanhao else ""))
    cur.execute(
        """SELECT d.dono_id, d.nome, r.dono_id, r.nome, t.transferido
           FROM transferencias_embriao t LEFT JOIN animais d ON d.id = t.dadora_id LEFT JOIN animais r ON r.id = t.receptora_id
           WHERE t.data_transferencia = %s AND t.utilizador = %s ORDER BY t.id""",
        (dia, utilizador),
    )
    for dd, dnome, rd, rnome, feita in cur.fetchall():
        if dd in donos and dnome:
            juntar(dd, f"{dnome} — {_t('web.trips.done.te' if feita else 'web.trips.done.lavado')}")
        if rd in donos and rnome:
            juntar(rd, f"{rnome} — {_t('web.trips.done.recebeu')}")
    cur.execute(
        """SELECT a.dono_id, a.nome, t.tipo, t.motivo FROM trabalho_diario t JOIN animais a ON a.id = t.animal_id
           WHERE t.concluida AND NOT COALESCE(t.cancelada, FALSE) AND t.data_conclusao = %s AND t.concluida_por = %s
             AND a.dono_id = ANY(%s) AND COALESCE(t.observacoes_conclusao, '') NOT LIKE 'Concluído via registo clínico%%'
           ORDER BY t.id""",
        (dia, utilizador, donos),
    )
    for dono, nome, tipo, motivo in cur.fetchall():
        o_que = (motivo or "").removeprefix("Tratamento:").strip() if tipo == "tratamento" and motivo else _t(f"web.task.{tipo}")
        juntar(dono, f"{nome} — {o_que}")
    return feito


class NotasIn(BaseModel):
    dono_id: int
    notas: str | None = Field(default=None, max_length=1000)


# ── Locais (Definições › Deslocações) ─────────────────────────────────────

@router.get("/locais")
def locais(_user: dict = Depends(get_current_user)):
    """Onde estão as éguas externas (o ponto das paragens no computador e
    quando o GPS falha): cavalo, proprietário, texto e ponto no mapa."""
    from backend.routers.localizacao import morada_do_dono

    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT e.id, a.id, a.nome, e.dono_id, d.nome, e.localizacao, e.localizacao_mapa
                   FROM estadias e JOIN animais a ON a.id = e.animal_id LEFT JOIN dono d ON d.id = e.dono_id
                   WHERE e.tipo_registo = 'externo' AND e.data_saida IS NULL
                   ORDER BY LOWER(d.nome), LOWER(a.nome)"""
            )
            linhas = cur.fetchall()
            moradas = {dono: morada_do_dono(cur, dono) for dono in {r[3] for r in linhas}}
    return [
        {
            "estadia_id": eid, "animal_id": aid, "animal": animal, "dono_id": dono, "proprietario": nome,
            "texto": texto, "mapa": mapa, "ponto": (lambda p: {"lat": p[0], "lng": p[1]} if p else None)(_ponto_texto(mapa)),
            "morada": moradas.get(dono),
        }
        for eid, aid, animal, dono, nome, texto, mapa in linhas
    ]


@router.get("/procurar")
def procurar(texto: str, _user: dict = Depends(get_current_user)):
    """Ponto de uma morada (procurar no mapa)."""
    p = calculo.procurar_morada(texto)
    if not p:
        raise _erro(404, "web.trips.error.address_not_found")
    return {"lat": round(p[0], 6), "lng": round(p[1], 6)}


# ── Voltas ────────────────────────────────────────────────────────────────

def _volta_do_dia(cur, utilizador: str, dia: date, em: datetime, iniciar: bool = False) -> int:
    """A volta a que pertence algo feito em `em`: a do dia que estava a correr
    nessa altura (aberta, ou que terminou depois — ex.: paragem feita sem rede
    e enviada mais tarde); senão uma volta nova (voltou à clínica e saiu de novo)."""
    cur.execute(
        """SELECT v.id, v.terminada_em,
                  COALESCE(v.iniciada_em, (SELECT MIN(p.em) FROM volta_paragens p WHERE p.volta_id = v.id))
           FROM voltas v WHERE v.utilizador = %s AND v.data = %s ORDER BY v.id DESC""",
        (utilizador, dia),
    )
    for vid, terminada, inicio in cur.fetchall():
        if iniciar:
            # Iniciar: continua a última se ainda está aberta.
            if terminada is None:
                cur.execute("UPDATE voltas SET iniciada_em = COALESCE(iniciada_em, %s) WHERE id = %s", (em, vid))
                return vid
            break
        if inicio is not None and em < inicio:
            continue
        if terminada is None or em <= terminada:
            return vid
        break
    cur.execute(
        "INSERT INTO voltas (utilizador, data, iniciada_em) VALUES (%s, %s, %s) RETURNING id",
        (utilizador, dia, em if iniciar else None),
    )
    return cur.fetchone()[0]


class IniciarIn(BaseModel):
    em: datetime | None = None


@router.post("/iniciar")
def iniciar(d: IniciarIn, user: dict = Depends(get_current_user)):
    em = (d.em or datetime.now()).astimezone()
    with get_connection() as conn:
        with conn.cursor() as cur:
            vid = _volta_do_dia(cur, user["username"][:50], dia_de_hoje(), em, iniciar=True)
        conn.commit()
    return {"id": vid}


class ParagemIn(BaseModel):
    """Uma de: animal_id (gravou-se algo nesta égua), tarefa_id (concluiu-se
    uma tarefa dela) ou dono_id ("Cheguei a…")."""
    animal_id: int | None = None
    tarefa_id: int | None = None
    dono_id: int | None = None
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)
    em: datetime | None = None


@router.post("/paragem")
def paragem(d: ParagemIn, user: dict = Depends(get_current_user)):
    em = (d.em or datetime.now()).astimezone()
    # O dia da volta é o da paragem (acrescentada depois, no computador, pode ser de ontem).
    dia = em.date() if d.em else dia_de_hoje()
    with get_connection() as conn:
        with conn.cursor() as cur:
            animal_id, dono, ponto_cliente = d.animal_id, d.dono_id, None
            if d.tarefa_id and not animal_id:
                cur.execute("SELECT animal_id FROM trabalho_diario WHERE id = %s", (d.tarefa_id,))
                r = cur.fetchone()
                animal_id = r and r[0]
            if animal_id and not dono:
                # Só conta uma égua que está fora (externa): na clínica não há deslocação.
                cur.execute(
                    """SELECT e.dono_id, e.localizacao_mapa FROM estadias e
                       WHERE e.animal_id = %s AND e.data_saida IS NULL AND e.tipo_registo = 'externo'
                       ORDER BY e.id DESC LIMIT 1""",
                    (animal_id,),
                )
                r = cur.fetchone()
                if not r:
                    return {"ignorada": True}
                dono, ponto_cliente = r[0], _ponto_texto(r[1])
            if not dono:
                raise _erro(422, "web.trips.error.client")
            if d.dono_id and (d.lat is None or d.lng is None):
                # "Cheguei a…" sem GPS (no computador): o ponto guardado de uma
                # égua externa do cliente; senão a morada dele no mapa.
                cur.execute(
                    """SELECT localizacao_mapa FROM estadias WHERE dono_id = %s AND tipo_registo = 'externo'
                       AND localizacao_mapa IS NOT NULL ORDER BY data_saida IS NULL DESC, id DESC""",
                    (dono,),
                )
                ponto_cliente = next((p for (v,) in cur.fetchall() if (p := _ponto_texto(v))), None)
                if not ponto_cliente:
                    from backend.routers.localizacao import morada_do_dono

                    ponto_cliente = calculo.procurar_morada(morada_do_dono(cur, dono))
            vid = _volta_do_dia(cur, user["username"][:50], dia, em)
            # O mesmo cliente seguido (várias éguas) conta uma paragem.
            cur.execute("SELECT dono_id FROM volta_paragens WHERE volta_id = %s ORDER BY em DESC, id DESC LIMIT 1", (vid,))
            ultima = cur.fetchone()
            if ultima and ultima[0] == dono:
                conn.commit()
                return {"volta_id": vid, "repetida": True}
            lat, lng, origem = d.lat, d.lng, "gps"
            if lat is None or lng is None:
                lat, lng, origem = (*ponto_cliente, "cliente") if ponto_cliente else (None, None, None)
            cur.execute(
                """INSERT INTO volta_paragens (volta_id, dono_id, animal_id, em, lat, lng, origem_ponto, manual)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s) RETURNING id""",
                (vid, dono, animal_id, em, lat, lng, origem, bool(d.dono_id)),
            )
            pid = cur.fetchone()[0]
            cur.execute("SELECT terminada_em IS NOT NULL FROM voltas WHERE id = %s", (vid,))
            fechada = cur.fetchone()[0]
        conn.commit()
    # Paragem que chegou depois de a volta fechar (feita antes, sem rede): recalcula.
    if fechada:
        recalcular(vid)
    return {"volta_id": vid, "paragem_id": pid}


def _faturada(cur, vid: int) -> bool:
    cur.execute(
        """SELECT 1 FROM faturacao_linhas f JOIN volta_km k ON k.id = f.ref_id
           WHERE f.tipo = 'deslocacao' AND NOT f.anulada AND k.volta_id = %s LIMIT 1""",
        (vid,),
    )
    return cur.fetchone() is not None


def _sua(cur, vid: int, user: dict, editar: bool = False) -> tuple:
    cur.execute("SELECT id, utilizador FROM voltas WHERE id = %s", (vid,))
    v = cur.fetchone()
    if not v or (v[1] != user["username"] and user["nivel"] not in GESTORES):
        raise _erro(404, "web.trips.error.not_found")
    if editar and _faturada(cur, vid):
        raise _erro(409, "web.trips.error.invoiced")
    return v


def recalcular(vid: int) -> None:
    """Km da volta e a parte de cada cliente (a partir das paragens)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            base = _clinica(cur)
            cur.execute(
                "SELECT dono_id, lat, lng FROM volta_paragens WHERE volta_id = %s AND lat IS NOT NULL ORDER BY em, id",
                (vid,),
            )
            paragens = [(dono, (float(lat), float(lng))) for dono, lat, lng in cur.fetchall()]
            cur.execute("SELECT km_ajustado, partes_manuais FROM voltas WHERE id = %s", (vid,))
            ajustado, manuais = cur.fetchone()
    if not base:
        return
    r = calculo.calcular(base, paragens)
    total = float(ajustado) if ajustado is not None else r["km"]
    soma = sum(r["partes"].values()) or 1
    partes = {c: round(total * k / soma, 1) for c, k in r["partes"].items()}
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE voltas SET km = %s, km_estimado = %s, calculada_em = NOW() WHERE id = %s",
                (r["km"], r["estimado"], vid),
            )
            # Km editados à mão: ficam como estão (só entram clientes novos, com o calculado).
            if manuais:
                for dono, k in partes.items():
                    cur.execute(
                        "INSERT INTO volta_km (volta_id, dono_id, km) VALUES (%s, %s, %s) ON CONFLICT (volta_id, dono_id) DO NOTHING",
                        (vid, dono, k),
                    )
                conn.commit()
                return
            # A mesma linha por cliente (o id é o que fica na faturação).
            cur.execute("DELETE FROM volta_km WHERE volta_id = %s AND NOT (dono_id = ANY(%s))", (vid, list(partes) or [0]))
            for dono, k in partes.items():
                cur.execute(
                    """INSERT INTO volta_km (volta_id, dono_id, km) VALUES (%s, %s, %s)
                       ON CONFLICT (volta_id, dono_id) DO UPDATE SET km = EXCLUDED.km""",
                    (vid, dono, k),
                )
        conn.commit()


class TerminarIn(BaseModel):
    em: datetime | None = None


@router.post("/{vid:int}/terminar")
def terminar(vid: int, d: TerminarIn, user: dict = Depends(get_current_user)):
    with get_connection() as conn:
        with conn.cursor() as cur:
            _sua(cur, vid, user, editar=True)
            cur.execute("UPDATE voltas SET terminada_em = %s WHERE id = %s", (d.em or datetime.now(), vid))
        conn.commit()
    recalcular(vid)
    return {"ok": True}


@router.post("/{vid:int}/calcular")
def calcular(vid: int, user: dict = Depends(get_current_user)):
    with get_connection() as conn:
        with conn.cursor() as cur:
            _sua(cur, vid, user, editar=True)
    recalcular(vid)
    return {"ok": True}


@router.delete("/{vid:int}/paragens/{pid:int}")
def tirar_paragem(vid: int, pid: int, user: dict = Depends(get_current_user)):
    with get_connection() as conn:
        with conn.cursor() as cur:
            _sua(cur, vid, user, editar=True)
            cur.execute("DELETE FROM volta_paragens WHERE id = %s AND volta_id = %s", (pid, vid))
        conn.commit()
    recalcular(vid)
    return {"ok": True}


class KmIn(BaseModel):
    """Km reais do dia (acertados à mão); null volta ao calculado."""
    km: float | None = Field(default=None, ge=0, le=2000)


@router.put("/{vid:int}/km")
def ajustar_km(vid: int, d: KmIn, user: dict = Depends(get_current_user)):
    with get_connection() as conn:
        with conn.cursor() as cur:
            _sua(cur, vid, user, editar=True)
            # Acertar o total reparte de novo (deixa de haver km por cliente à mão).
            cur.execute("UPDATE voltas SET km_ajustado = %s, partes_manuais = FALSE WHERE id = %s", (d.km, vid))
        conn.commit()
    recalcular(vid)
    return {"ok": True}


class Parte(BaseModel):
    dono_id: int
    km: float = Field(ge=0, le=2000)


class PartesIn(BaseModel):
    """Km de cada cliente editados à mão (0 tira o cliente desta volta)."""
    partes: list[Parte] = Field(min_length=1, max_length=50)


@router.put("/{vid:int}/partes")
def editar_partes(vid: int, d: PartesIn, user: dict = Depends(get_current_user)):
    with get_connection() as conn:
        with conn.cursor() as cur:
            _sua(cur, vid, user, editar=True)
            for p in d.partes:
                if p.km <= 0:
                    cur.execute("DELETE FROM volta_km WHERE volta_id = %s AND dono_id = %s", (vid, p.dono_id))
                    continue
                cur.execute(
                    """INSERT INTO volta_km (volta_id, dono_id, km) VALUES (%s, %s, %s)
                       ON CONFLICT (volta_id, dono_id) DO UPDATE SET km = EXCLUDED.km""",
                    (vid, p.dono_id, round(p.km, 1)),
                )
            cur.execute("UPDATE voltas SET partes_manuais = TRUE WHERE id = %s", (vid,))
        conn.commit()
    return {"ok": True}


@router.put("/{vid:int}/notas")
def notas(vid: int, d: NotasIn, user: dict = Depends(get_current_user)):
    """O que mais se fez neste cliente (escrito à mão)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            _sua(cur, vid, user)
            cur.execute(
                "UPDATE volta_km SET notas = %s WHERE volta_id = %s AND dono_id = %s",
                ((d.notas or "").strip() or None, vid, d.dono_id),
            )
            if cur.rowcount == 0:
                raise _erro(404, "web.trips.error.not_found")
        conn.commit()
    return {"ok": True}


@router.post("/{vid:int}/repor")
def repor(vid: int, user: dict = Depends(get_current_user)):
    """Volta aos km calculados (tira os acertos à mão)."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            _sua(cur, vid, user, editar=True)
            cur.execute("UPDATE voltas SET partes_manuais = FALSE, km_ajustado = NULL WHERE id = %s", (vid,))
        conn.commit()
    recalcular(vid)
    return {"ok": True}


def _fechar_dias_anteriores(utilizador: str | None) -> None:
    """Voltas de dias anteriores que ficaram abertas: voltou à clínica nesse dia."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """UPDATE voltas SET terminada_em = (data + TIME '23:59')::timestamptz
                   WHERE terminada_em IS NULL AND data < equicore_hoje() AND (%s::text IS NULL OR utilizador = %s)
                   RETURNING id""",
                (utilizador, utilizador),
            )
            fechadas = [r[0] for r in cur.fetchall()]
            cur.execute(
                "SELECT id FROM voltas WHERE terminada_em IS NOT NULL AND calculada_em IS NULL AND (%s::text IS NULL OR utilizador = %s)",
                (utilizador, utilizador),
            )
            por_calcular = [r[0] for r in cur.fetchall()]
        conn.commit()
    for vid in {*fechadas, *por_calcular}:
        recalcular(vid)


def _listar(where: str, params: tuple) -> list[dict]:
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""SELECT v.id, v.utilizador, v.data, v.iniciada_em, v.terminada_em, v.km, v.km_estimado, v.km_ajustado,
                           (SELECT nome_completo FROM usuarios u WHERE u.username = v.utilizador), v.partes_manuais
                    FROM voltas v WHERE {where} ORDER BY v.data DESC, v.id DESC""",
                params,
            )
            voltas = cur.fetchall()
            ids = [v[0] for v in voltas] or [0]
            cur.execute(
                """SELECT p.volta_id, p.id, p.dono_id, d.nome, p.em, p.lat, p.lng, p.origem_ponto, p.manual, a.nome
                   FROM volta_paragens p JOIN dono d ON d.id = p.dono_id LEFT JOIN animais a ON a.id = p.animal_id
                   WHERE p.volta_id = ANY(%s) ORDER BY p.em, p.id""",
                (ids,),
            )
            paragens: dict[int, list] = {}
            for vid, pid, dono, nome, em, lat, lng, origem, manual, animal in cur.fetchall():
                paragens.setdefault(vid, []).append({
                    "id": pid, "dono_id": dono, "cliente": nome, "em": em.isoformat(), "animal": animal,
                    "lat": float(lat) if lat is not None else None, "lng": float(lng) if lng is not None else None,
                    "origem_ponto": origem, "manual": manual,
                })
            cur.execute(
                """SELECT k.volta_id, k.dono_id, d.nome, k.km,
                          EXISTS (SELECT 1 FROM faturacao_linhas f WHERE f.tipo = 'deslocacao' AND f.ref_id = k.id AND NOT f.anulada),
                          k.notas
                   FROM volta_km k JOIN dono d ON d.id = k.dono_id WHERE k.volta_id = ANY(%s) ORDER BY k.km DESC""",
                (ids,),
            )
            partes: dict[int, list] = {}
            for vid, dono, nome, k, faturado, nota in cur.fetchall():
                partes.setdefault(vid, []).append({"dono_id": dono, "cliente": nome, "km": float(k), "faturado": faturado, "notas": nota})
            # O que se fez em cada cliente nesse dia (de quem fez a volta).
            for vid, u, dia, *_ in voltas:
                ps = partes.get(vid, [])
                feito = feito_nos_clientes(cur, u, dia, [p["dono_id"] for p in ps])
                for p in ps:
                    p["feito"] = feito.get(p["dono_id"], [])
            clinica = _clinica(cur)
    return [
        {
            "id": vid, "utilizador": u, "nome": nome or u, "data": dia.isoformat(),
            "iniciada_em": ini.isoformat() if ini else None, "terminada_em": fim.isoformat() if fim else None,
            "km": float(k) if k is not None else None, "estimado": est,
            "km_ajustado": float(aj) if aj is not None else None,
            "paragens": paragens.get(vid, []), "partes": partes.get(vid, []), "partes_manuais": manuais,
            "clinica": {"lat": clinica[0], "lng": clinica[1]} if clinica else None,
        }
        for vid, u, dia, ini, fim, k, est, aj, nome, manuais in voltas
    ]


@router.get("/hoje")
def hoje(user: dict = Depends(get_current_user)):
    """A volta de hoje de quem está a usar a app (ou nada)."""
    _fechar_dias_anteriores(user["username"])
    v = _listar("v.utilizador = %s AND v.data = %s", (user["username"], dia_de_hoje()))
    return v[0] if v else None


@router.get("")
def listar(inicio: date, fim: date, utilizador: str | None = None, user: dict = Depends(get_current_user)):
    """Voltas de um período: as próprias; Gestor e Administrador veem as de todos."""
    if fim < inicio:
        raise _erro(422, "web.billing.error.bad_period")
    if user["nivel"] not in GESTORES:
        utilizador = user["username"]
    _fechar_dias_anteriores(utilizador)
    return _listar(
        "v.data BETWEEN %s AND %s AND (%s::text IS NULL OR v.utilizador = %s)",
        (inicio, fim, utilizador, utilizador),
    )
