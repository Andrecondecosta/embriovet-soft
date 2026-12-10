"""API nova (FastAPI): Transferência de embrião — contra a base de TESTE.

Cria um dono, um garanhão, uma dadora inseminada (prefixo `__api_test__`)
e duas receptoras (uma sem entrada aberta); apaga tudo no fim.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.routers.estadias import estado_reprodutivo
from modules.db import get_connection
from modules.repositories.insemination_repo import registar_inseminacao_completa
from modules.services.auth_service import criar_hash_password

P = "__api_test__"


def _um(sql, params=()):
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            row = cur.fetchone() if cur.description else None
        conn.commit()
    return row


@pytest.fixture
def ctx():
    username = f"{P}{uuid.uuid4().hex[:8]}"
    _um(
        """INSERT INTO usuarios (username, nome_completo, password_hash, nivel, ativo, must_change_password)
           VALUES (%s, 'Teste API', %s, 'Gestor', TRUE, FALSE)""",
        (username, criar_hash_password("segredo123")),
    )
    c = TestClient(app)
    assert c.post("/api/auth/login", json={"username": username, "password": "segredo123"}).status_code == 200
    dono = _um("INSERT INTO dono (nome, ativo) VALUES (%s, TRUE) RETURNING id", (f"{P}dono{uuid.uuid4().hex[:6]}",))[0]
    nome_g = f"{P}Pai{uuid.uuid4().hex[:6]}"
    _um("INSERT INTO animais (nome, tipo, ativo) VALUES (%s, 'garanhao', TRUE)", (nome_g,))
    nome_m = f"{P}Mae{uuid.uuid4().hex[:6]}"
    mae = _um("INSERT INTO animais (nome, tipo, dono_id, ativo) VALUES (%s, 'egua', %s, TRUE) RETURNING id", (nome_m, dono))[0]
    eid = _um(
        """INSERT INTO estadias (tipo_registo, animal_id, dono_id, data_entrada, motivo, estado)
           VALUES ('visita', %s, %s, CURRENT_DATE, 'inseminacao', 'visitante') RETURNING id""",
        (mae, dono),
    )[0]
    dia_ins = date.today() - timedelta(days=9)
    registar_inseminacao_completa(
        animal_id_egua=mae, estadia_id=eid, dono_id=dono, garanhao_nome=nome_g,
        data_inseminacao=dia_ins, registros=[], fresco=True, criar_tarefa_d1=False,
    )
    _um(
        """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo)
           VALUES (%s, %s, CURRENT_DATE, 'transferencia_embriao', 'Transferência de embrião')""",
        (mae, eid),
    )
    rec = [
        _um("INSERT INTO animais (nome, tipo, dono_id, ativo, is_receptora) VALUES (%s, 'receptora', %s, TRUE, TRUE) RETURNING id",
            (f"{P}Rec{n}{uuid.uuid4().hex[:4]}", dono))[0]
        for n in range(2)
    ]
    yield {"c": c, "mae": mae, "nome_m": nome_m, "pai": nome_g, "dia_ins": dia_ins, "rec": rec}
    sub = "SELECT id FROM animais WHERE nome LIKE %s"
    for sql in (
        f"DELETE FROM trabalho_diario WHERE animal_id IN ({sub})",
        f"DELETE FROM acompanhamento_inseminacao WHERE animal_id IN ({sub})",
        f"UPDATE inseminacoes SET transferencia_id = NULL WHERE animal_id_egua IN ({sub})",
        f"DELETE FROM transferencias_embriao WHERE dadora_id IN ({sub})",
        f"DELETE FROM inseminacoes WHERE animal_id_egua IN ({sub})",
        f"DELETE FROM estadias WHERE animal_id IN ({sub})",
    ):
        _um(sql, (f"{P}%",))
    _um("DELETE FROM animais WHERE nome LIKE %s", (f"{P}%",))
    _um("DELETE FROM dono WHERE id = %s", (dono,))
    _um("DELETE FROM user_sessions WHERE username = %s", (username,))
    _um("DELETE FROM usuarios WHERE username = %s", (username,))


def test_transferir_embriao_para_a_receptora(ctx):
    c, mae, rec = ctx["c"], ctx["mae"], ctx["rec"]
    url = f"/api/animais/{mae}/transferencia"
    p = c.get(url).json()
    assert p["dadora"]["inseminacao"]["garanhao"] == ctx["pai"] and p["dadora"]["tarefa"] is not None
    assert set(rec) <= {r["id"] for r in p["receptoras"]}

    dia_dg = date.today() + timedelta(days=6)
    assert c.post(url, json={"transferido": True, "embrioes": []}).status_code == 422
    assert c.post(url, json={"transferido": True, "embrioes": [{"receptora_id": mae, "data_diagnostico": dia_dg.isoformat()}]}).status_code == 422
    r = c.post(url, json={"transferido": True, "congelados": 2, "embrioes": [{"receptora_id": rec[0], "data_diagnostico": dia_dg.isoformat()}]})
    assert r.status_code == 200, r.text

    # Receptora sem entrada: abre-se uma visita (embrião); o embrião fica com a
    # data da inseminação da dadora e o DG no dia escolhido.
    assert _um("SELECT tipo_registo, motivo FROM estadias WHERE animal_id = %s AND data_saida IS NULL", (rec[0],)) == ("visita", "embriao")
    dia, tid, fresco = _um("SELECT data_inseminacao, transferencia_id, fresco FROM inseminacoes WHERE animal_id_egua = %s", (rec[0],))
    assert dia == ctx["dia_ins"] and tid is not None and fresco is True
    assert _um("SELECT data_tarefa FROM trabalho_diario WHERE animal_id = %s AND tipo = 'diagnostico_gestacao' AND NOT concluida", (rec[0],))[0] == dia_dg
    # A dadora: a transferência fica feita, a inseminação fecha, falta a próxima consulta.
    assert _um("SELECT COUNT(*) FROM trabalho_diario WHERE animal_id = %s AND tipo = 'transferencia_embriao' AND NOT concluida", (mae,))[0] == 0
    assert c.get(f"/api/animais/{mae}/proxima-consulta").json()["falta"] is True
    estado = estado_reprodutivo([mae, rec[0]])
    assert estado[mae]["resultado"] == "falhou"
    assert estado[mae]["transferencia"] == {"data": date.today().isoformat(), "transferido": True, "congelados": 2}
    assert estado[rec[0]]["embriao"] == f"{ctx['nome_m']} × {ctx['pai']}"
    # No diário clínico da receptora aparece como embrião (a mãe).
    hist = c.get(f"/api/animais/{rec[0]}/registos").json()["historico"]
    assert hist[0]["inseminacao"]["embriao_mae"] == ctx["nome_m"]
    # No da dadora aparece a transferência: para que receptora, o DG e os congelados.
    tr = next(h["transferencia"] for h in c.get(f"/api/animais/{mae}/registos").json()["historico"] if h.get("transferencia"))
    assert tr["transferido"] is True and tr["congelados"] == 2
    assert tr["receptoras"][0]["data_diagnostico"] == dia_dg.isoformat() and tr["receptoras"][0]["resultado"] == "pendente"


def test_sem_embriao(ctx):
    c, mae = ctx["c"], ctx["mae"]
    url = f"/api/animais/{mae}/transferencia"
    assert c.post(url, json={"transferido": False, "embrioes": [{"receptora_id": ctx["rec"][0], "data_diagnostico": "2099-01-01"}]}).status_code == 422
    assert c.post(url, json={"transferido": False}).status_code == 200
    assert estado_reprodutivo([mae])[mae]["transferencia"]["transferido"] is False
    tr = next(h["transferencia"] for h in c.get(f"/api/animais/{mae}/registos").json()["historico"] if h.get("transferencia"))
    assert tr["transferido"] is False and tr["receptoras"] == []
    assert _um("SELECT COUNT(*) FROM inseminacoes WHERE transferencia_id IS NOT NULL AND animal_id_egua = ANY(%s)", (ctx["rec"],))[0] == 0
