"""Deslocações (km): voltas da clínica aos clientes, paragens ao gravar em
éguas externas, repartição pela estrada partilhada e faturação por cliente.
Sem chave do mapa nos testes: a estimativa (linha reta × 1,3)."""

from __future__ import annotations

import uuid
from datetime import date, timedelta

import pytest

from backend import km as calculo
from tests.test_api_registo_clinico import _exec, _todas, ctx  # noqa: F401 — ctx é a fixture

K = 1 / 111  # ~1 km em latitude
CLINICA = (41.0, -8.0)


def test_regra_da_estrada_partilhada(monkeypatch):
    # A a 5 km; B, C, D numa aldeia a 40 km, na mesma direção: os primeiros
    # 5 km repartem-se pelos 4 e os 35 seguintes pelos 3.
    monkeypatch.delenv("ORS_API_KEY", raising=False)
    pts = {1: (41.0 + 3.85 * K, -8.0), 2: (41.0 + 30.8 * K, -8.0), 3: (41.0 + 30.8 * K, -7.995), 4: (41.0 + 30.9 * K, -8.004)}
    r = calculo.calcular(CLINICA, list(pts.items()))
    assert r["estimado"] is True and 80 < r["km"] < 84
    assert r["partes"][1] < 3 and all(25 < r["partes"][c] < 28 for c in (2, 3, 4))
    assert abs(sum(r["partes"].values()) - r["km"]) < 0.3
    # Clientes para lados diferentes não partilham estrada.
    r = calculo.calcular(CLINICA, [(1, (41.0 + 18 * K, -8.0)), (2, (41.0 - 18 * K, -8.0))])
    assert abs(r["partes"][1] - r["partes"][2]) < 0.5


@pytest.fixture
def volta(ctx, monkeypatch):  # noqa: F811
    monkeypatch.delenv("ORS_API_KEY", raising=False)
    _exec("UPDATE app_settings SET clinica_lat = %s, clinica_lng = %s", CLINICA)
    yield ctx
    _exec("DELETE FROM faturacao_linhas WHERE tipo = 'deslocacao' AND fatura_numero LIKE '__api_test__%%'")
    _exec("DELETE FROM voltas WHERE utilizador LIKE '__api_test__%%'")


def _externa(ctx, nome_dono):
    aid = ctx["animal"]()
    dono = _exec("INSERT INTO dono (nome, ativo) VALUES (%s, TRUE) RETURNING id", (f"__api_test__{nome_dono}{uuid.uuid4().hex[:4]}",))[0]
    _exec("UPDATE estadias SET tipo_registo = 'externo', dono_id = %s WHERE animal_id = %s", (dono, aid))
    return aid, dono


def test_volta_com_paragens_e_faturacao(volta):
    c = volta["c"]
    a1, d1 = _externa(volta, "Perto")
    a2, d2 = _externa(volta, "Aldeia")
    a3, _ = _externa(volta, "Aldeia2")
    interna = volta["animal"]()  # na clínica: não é deslocação
    assert c.post("/api/voltas/iniciar", json={}).status_code == 200
    assert c.post("/api/voltas/paragem", json={"animal_id": interna, "lat": 41.0, "lng": -8.0}).json() == {"ignorada": True}
    assert "paragem_id" in c.post("/api/voltas/paragem", json={"animal_id": a1, "lat": 41.0 + 3.85 * K, "lng": -8.0}).json()
    # A mesma égua / o mesmo cliente seguido conta uma vez.
    assert c.post("/api/voltas/paragem", json={"animal_id": a1, "lat": 41.0 + 3.86 * K, "lng": -8.0}).json()["repetida"] is True
    c.post("/api/voltas/paragem", json={"animal_id": a2, "lat": 41.0 + 30.8 * K, "lng": -8.0})
    c.post("/api/voltas/paragem", json={"animal_id": a3, "lat": 41.0 + 30.8 * K, "lng": -7.995})
    v = c.get("/api/voltas/hoje").json()
    assert len(v["paragens"]) == 3
    assert c.post(f"/api/voltas/{v['id']}/terminar", json={}).status_code == 200
    v = c.get("/api/voltas/hoje").json()
    partes = {p["dono_id"]: p["km"] for p in v["partes"]}
    # 3 clientes: os primeiros 5 km por 3 (ida e volta ≈ 3,4 km); o resto pelos 2 da aldeia.
    assert v["estimado"] is True and 3 < partes[d1] < 4 and partes[d2] > 35
    # Km reais acertados à mão: as partes seguem a mesma proporção.
    assert c.put(f"/api/voltas/{v['id']}/km", json={"km": 100}).status_code == 200
    v = c.get("/api/voltas/hoje").json()
    assert abs(sum(p["km"] for p in v["partes"]) - 100) < 0.3

    # Faturação › Deslocações: km por cliente.
    hoje = date.today().isoformat()
    _exec("UPDATE usuarios SET acesso_faturacao = 'editar' WHERE username LIKE '__api_test__%%'")
    linhas = c.get("/api/faturacao/por-faturar", params={"inicio": hoje, "fim": hoje, "tipo": "deslocacao", "dono_id": d2}).json()
    assert len(linhas) == 1 and linhas[0]["quantidade"] == next(p["km"] for p in v["partes"] if p["dono_id"] == d2)
    f = {"dono_id": d2, "fatura_numero": f"__api_test__{uuid.uuid4().hex[:6]}", "fatura_data": hoje,
         "linhas": [{"tipo": "deslocacao", "ref_id": linhas[0]["ref_id"], "inicio": hoje, "fim": hoje}]}
    assert c.post("/api/faturacao/faturar", json={"faturas": [f]}).json() == {"linhas": 1}
    # Já faturada: a volta não se mexe.
    assert c.put(f"/api/voltas/{v['id']}/km", json={"km": 50}).json()["detail"]["code"] == "web.trips.error.invoiced"


def test_volta_de_ontem_aberta_fecha_sozinha(volta):
    c = volta["c"]
    a1, _ = _externa(volta, "Ontem")
    ontem = (date.today() - timedelta(days=1)).isoformat()
    # Feita ontem sem rede (dia do aparelho) e esquecida aberta.
    assert c.post("/api/voltas/paragem", json={"animal_id": a1, "lat": 41.0 + 10 * K, "lng": -8.0},
                  headers={"X-Pedido": str(uuid.uuid4()), "X-Feito-Em": ontem}).status_code == 200
    v = c.get("/api/voltas", params={"inicio": ontem, "fim": ontem}).json()
    assert len(v) == 1 and v[0]["terminada_em"] and v[0]["km"] and 25 < v[0]["km"] < 28


def test_voltou_a_clinica_e_saiu_de_novo_sao_duas_voltas(volta):
    from datetime import datetime, timedelta as td

    c = volta["c"]
    a1, _ = _externa(volta, "Manha")
    a2, _ = _externa(volta, "Tarde")
    agora = datetime.now().astimezone()
    c.post("/api/voltas/iniciar", json={"em": (agora - td(hours=5)).isoformat()})
    c.post("/api/voltas/paragem", json={"animal_id": a1, "lat": 41.0 + 10 * K, "lng": -8.0, "em": (agora - td(hours=4)).isoformat()})
    v1 = c.get("/api/voltas/hoje").json()["id"]
    c.post(f"/api/voltas/{v1}/terminar", json={"em": (agora - td(hours=3)).isoformat()})
    # Saiu de novo à tarde: volta nova.
    c.post("/api/voltas/iniciar", json={"em": (agora - td(hours=2)).isoformat()})
    c.post("/api/voltas/paragem", json={"animal_id": a2, "lat": 41.0 - 10 * K, "lng": -8.0, "em": (agora - td(hours=1)).isoformat()})
    v2 = c.get("/api/voltas/hoje").json()["id"]
    assert v2 != v1
    # Uma paragem da manhã que só chegou agora (sem rede) vai para a volta da manhã.
    a3, _ = _externa(volta, "ManhaOffline")
    r = c.post("/api/voltas/paragem", json={"animal_id": a3, "lat": 41.0 + 11 * K, "lng": -8.0, "em": (agora - td(hours=3, minutes=30)).isoformat()})
    assert r.json()["volta_id"] == v1
    hoje = date.today().isoformat()
    assert len(c.get("/api/voltas", params={"inicio": hoje, "fim": hoje}).json()) == 2


def test_cheguei_no_computador_usa_o_ponto_do_cliente_e_o_dia_escolhido(volta):
    from datetime import datetime, timedelta as td

    c = volta["c"]
    _, dono = _externa(volta, "Escritorio")
    _exec("UPDATE estadias SET localizacao_mapa = '41.2, -8.1' WHERE dono_id = %s", (dono,))
    ontem = (datetime.now().astimezone() - td(days=1)).replace(hour=15, minute=0)
    r = c.post("/api/voltas/paragem", json={"dono_id": dono, "em": ontem.isoformat()}).json()
    p = _todas("SELECT lat, lng, origem_ponto FROM volta_paragens WHERE id = %s", (r["paragem_id"],))[0]
    assert (float(p[0]), float(p[1]), p[2]) == (41.2, -8.1, "cliente")
    assert _todas("SELECT data FROM voltas WHERE id = %s", (r["volta_id"],))[0][0] == ontem.date()


def test_editar_km_de_cada_cliente(volta):
    c = volta["c"]
    a1, d1 = _externa(volta, "EdA")
    a2, d2 = _externa(volta, "EdB")
    c.post("/api/voltas/paragem", json={"animal_id": a1, "lat": 41.0 + 5 * K, "lng": -8.0})
    c.post("/api/voltas/paragem", json={"animal_id": a2, "lat": 41.0 + 20 * K, "lng": -8.0})
    v = c.get("/api/voltas/hoje").json()
    c.post(f"/api/voltas/{v['id']}/terminar", json={})
    assert c.put(f"/api/voltas/{v['id']}/partes", json={"partes": [{"dono_id": d1, "km": 12.34}]}).status_code == 200
    v = c.get("/api/voltas/hoje").json()
    assert v["partes_manuais"] is True and {p["dono_id"]: p["km"] for p in v["partes"]}[d1] == 12.3
    # Recalcular (ex.: tirar/juntar paragem) não mexe no que se editou.
    c.post(f"/api/voltas/{v['id']}/calcular")
    assert {p["dono_id"]: p["km"] for p in c.get("/api/voltas/hoje").json()["partes"]}[d1] == 12.3
    # 0 km tira o cliente; repor volta ao calculado.
    c.put(f"/api/voltas/{v['id']}/partes", json={"partes": [{"dono_id": d2, "km": 0}]})
    assert d2 not in {p["dono_id"] for p in c.get("/api/voltas/hoje").json()["partes"]}
    c.post(f"/api/voltas/{v['id']}/repor")
    v = c.get("/api/voltas/hoje").json()
    assert v["partes_manuais"] is False and {p["dono_id"] for p in v["partes"]} == {d1, d2}


def test_locais_dos_cavalos_externos(volta):
    c = volta["c"]
    aid, dono = _externa(volta, "Local")
    eid = _todas("SELECT id FROM estadias WHERE animal_id = %s", (aid,))[0][0]
    assert c.put(f"/api/estadias/{eid}/localizacao", json={"texto": "Herdade X", "mapa": "41.3, -8.2"}).status_code == 200
    l = next(x for x in c.get("/api/voltas/locais").json() if x["estadia_id"] == eid)
    assert l["texto"] == "Herdade X" and l["ponto"] == {"lat": 41.3, "lng": -8.2} and l["dono_id"] == dono
    # A localização da clínica muda-se (Gestor).
    assert c.put("/api/voltas/clinica", json={"lat": 41.5, "lng": -8.3}).status_code == 200
    assert c.get("/api/voltas/clinica").json() == {"lat": 41.5, "lng": -8.3}


def test_o_que_foi_feito_no_cliente_e_notas(volta):
    from tests.test_api_registo_clinico import _registo

    c = volta["c"]
    aid, dono = _externa(volta, "Feito")
    _exec("UPDATE animais SET dono_id = %s WHERE id = %s", (dono, aid))
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 2})).status_code == 201
    c.post("/api/voltas/paragem", json={"animal_id": aid, "lat": 41.0 + 8 * K, "lng": -8.0})
    v = c.get("/api/voltas/hoje").json()
    c.post(f"/api/voltas/{v['id']}/terminar", json={})
    nome = _todas("SELECT nome FROM animais WHERE id = %s", (aid,))[0][0]
    parte = next(p for p in c.get("/api/voltas/hoje").json()["partes"] if p["dono_id"] == dono)
    assert parte["feito"] == [f"{nome} — Consulta"]
    assert c.put(f"/api/voltas/{v['id']}/notas", json={"dono_id": dono, "notas": " Ecografia à poldra "}).status_code == 200
    # Vai na linha da faturação (detalhe), para pôr ou não na folha.
    hoje = date.today().isoformat()
    _exec("UPDATE usuarios SET acesso_faturacao = 'editar' WHERE username LIKE '__api_test__%%'")
    linha = c.get("/api/faturacao/por-faturar", params={"inicio": hoje, "fim": hoje, "tipo": "deslocacao", "dono_id": dono}).json()[0]
    assert linha["detalhe"] == [f"{nome} — Consulta", "Ecografia à poldra"]
