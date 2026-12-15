"""Trabalho offline: o mesmo envio duas vezes não grava duas vezes, e uma
gravação feita offline usa o dia em que foi feita (X-Feito-Em)."""

from __future__ import annotations

import uuid
from datetime import date, timedelta

from tests.test_api_registo_clinico import _exec, _registo, _todas, ctx  # noqa: F401 — ctx é a fixture


def test_mesmo_pedido_duas_vezes_grava_uma(ctx):  # noqa: F811
    c, aid = ctx["c"], ctx["animal"]()
    cab = {"X-Pedido": str(uuid.uuid4())}
    r1 = c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 2}), headers=cab)
    r2 = c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 2}), headers=cab)
    assert r1.status_code == r2.status_code == 201 and r1.json() == r2.json()
    assert _todas("SELECT COUNT(*) FROM registo_clinico WHERE animal_id = %s", (aid,))[0][0] == 1
    # Um erro de validação também se repete igual (não se grava nada).
    cab = {"X-Pedido": str(uuid.uuid4())}
    e1 = c.put(f"/api/animais/{aid}/proxima-consulta", json={"data": date.today().isoformat()}, headers=cab)
    e2 = c.put(f"/api/animais/{aid}/proxima-consulta", json={"data": date.today().isoformat()}, headers=cab)
    assert e1.status_code == e2.status_code == 422 and e1.json() == e2.json()


def test_feito_ontem_usa_o_dia_de_ontem(ctx):  # noqa: F811
    c, aid = ctx["c"], ctx["animal"](tarefa="tratamento")
    ontem = (date.today() - timedelta(days=1)).isoformat()
    _exec("UPDATE trabalho_diario SET data_tarefa = %s WHERE animal_id = %s", (ontem, aid))
    cab = {"X-Pedido": str(uuid.uuid4()), "X-Feito-Em": ontem}
    # O registo de ontem fecha o tratamento marcado para ontem (era o dia dele).
    r = c.post(f"/api/animais/{aid}/registos", json={**_registo(CER={"grau": 1}), "data_registo": f"{ontem}T10:00"}, headers=cab)
    assert r.status_code == 201 and r.json()["tarefas_concluidas"] == 1
    # Marcada ontem para hoje: aceita-se (hoje era o futuro quando foi feita).
    cab = {"X-Pedido": str(uuid.uuid4()), "X-Feito-Em": ontem}
    assert c.put(f"/api/animais/{aid}/proxima-consulta", json={"data": date.today().isoformat()}, headers=cab).status_code == 200
    # Um dia no futuro não vale (relógio errado): conta hoje.
    cab = {"X-Pedido": str(uuid.uuid4()), "X-Feito-Em": (date.today() + timedelta(days=3)).isoformat()}
    assert c.put(f"/api/animais/{aid}/proxima-consulta", json={"data": date.today().isoformat()}, headers=cab).status_code == 422
