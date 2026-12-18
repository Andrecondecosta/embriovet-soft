"""API nova (FastAPI): Trabalho diário — contra a base de TESTE."""

from __future__ import annotations

import uuid
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from modules.db import get_connection
from modules.repositories.dashboard_repo import carregar_resumo_tarefas_hoje
from modules.services.auth_service import criar_hash_password

PREFIXO = "__api_test__"


@pytest.fixture
def client():
    username = f"{PREFIXO}{uuid.uuid4().hex[:8]}"
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO usuarios (username, nome_completo, password_hash, nivel, ativo, must_change_password)
                VALUES (%s, 'Teste API', %s, 'Gestor', TRUE, FALSE)
                """,
                (username, criar_hash_password("segredo123")),
            )
        conn.commit()
    c = TestClient(app)
    assert c.post("/api/auth/login", json={"username": username, "password": "segredo123"}).status_code == 200
    yield c
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM trabalho_diario WHERE animal_id IN (SELECT id FROM animais WHERE nome LIKE %s)", (f"{PREFIXO}%",))
            cur.execute("DELETE FROM estadias WHERE animal_id IN (SELECT id FROM animais WHERE nome LIKE %s)", (f"{PREFIXO}%",))
            cur.execute("DELETE FROM animais WHERE nome LIKE %s", (f"{PREFIXO}%",))
            cur.execute("DELETE FROM dono WHERE nome LIKE %s", (f"{PREFIXO}%",))
            cur.execute("DELETE FROM user_sessions WHERE username = %s", (username,))
            cur.execute("DELETE FROM usuarios WHERE username = %s", (username,))
        conn.commit()


def _tarefa(dias_atras: int, tipo: str = "verificar_ovulacao") -> int:
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("INSERT INTO animais (nome, tipo, ativo) VALUES (%s, 'egua', TRUE) RETURNING id", (f"{PREFIXO}{uuid.uuid4().hex[:6]}",))
            aid = cur.fetchone()[0]
            cur.execute(
                """
                INSERT INTO trabalho_diario (animal_id, data_tarefa, tipo, motivo, urgencia)
                VALUES (%s, %s, %s, 'teste', 'hoje') RETURNING id
                """,
                (aid, date.today() - timedelta(days=dias_atras), tipo),
            )
            tid = cur.fetchone()[0]
        conn.commit()
    return tid


def test_lista_do_dia_e_atrasadas(client):
    hoje, atrasada = _tarefa(0), _tarefa(3)
    r = client.get("/api/trabalho").json()
    assert r["resumo"] == carregar_resumo_tarefas_hoje()
    assert any(x["tarefa_id"] == hoje for x in r["por_fazer"])
    linha = next(x for x in r["atrasadas"] if x["tarefa_id"] == atrasada)
    assert linha["dias_atraso"] == 3
    assert not any(x["tarefa_id"] == atrasada for x in r["por_fazer"])
    # Um dia anterior à tarefa atrasada já não a mostra.
    antes = client.get("/api/trabalho", params={"dia": (date.today() - timedelta(days=5)).isoformat()}).json()
    assert not any(x["tarefa_id"] in (hoje, atrasada) for x in antes["por_fazer"] + antes["atrasadas"])


def test_gerar_primeira_observacao_e_idempotente(client):
    client.post("/api/trabalho/gerar")
    assert client.post("/api/trabalho/gerar").json()["criadas"] == 0


def _internado(tipo: str, registo_novo: bool = False) -> int:
    """Animal com estadia aberta (visita); opcionalmente com um registo clínico novo."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("INSERT INTO animais (nome, tipo, ativo) VALUES (%s, %s, TRUE) RETURNING id", (f"{PREFIXO}{uuid.uuid4().hex[:6]}", tipo))
            aid = cur.fetchone()[0]
            cur.execute("INSERT INTO dono (nome) VALUES (%s) RETURNING id", (f"{PREFIXO}{uuid.uuid4().hex[:6]}",))
            dono = cur.fetchone()[0]
            cur.execute(
                """INSERT INTO estadias (tipo_registo, animal_id, dono_id, data_entrada, motivo, estado)
                   VALUES ('visita', %s, %s, CURRENT_DATE, %s, 'visitante') RETURNING id""",
                (aid, dono, "colheita" if tipo == "garanhao" else "diagnostico"),
            )
            eid = cur.fetchone()[0]
            if registo_novo:
                cur.execute(
                    "INSERT INTO registo_clinico (animal_id, estadia_id, data_registo, dados) VALUES (%s, %s, NOW(), '{}')",
                    (aid, eid),
                )
        conn.commit()
    return aid


def _primeiras_observacoes(aid: int) -> int:
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM trabalho_diario WHERE animal_id = %s AND tipo = 'primeira_observacao'", (aid,))
            return cur.fetchone()[0]


def test_primeira_observacao_nao_inclui_garanhoes_nem_eguas_com_registo_novo(client):
    garanhao = _internado("garanhao")
    egua_com_registo = _internado("egua", registo_novo=True)
    egua_sem_registo = _internado("egua")
    client.post("/api/trabalho/gerar")
    try:
        assert _primeiras_observacoes(garanhao) == 0
        assert _primeiras_observacoes(egua_com_registo) == 0
        assert _primeiras_observacoes(egua_sem_registo) == 1
    finally:
        with get_connection() as conn:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM registo_clinico WHERE animal_id = %s", (egua_com_registo,))
            conn.commit()


def _ids(r):
    return {x["tarefa_id"] for x in r["por_fazer"] + r["atrasadas"]}


def test_concluir_e_cancelar_a_mao(client):
    hoje, atrasada = _tarefa(0), _tarefa(4, "tratamento")
    # O D+1 fecha-se com a resposta (ovulação), não com "concluir"; as consultas na consulta.
    assert client.post(f"/api/trabalho/{hoje}/concluir", json={}).json()["detail"]["code"] == "web.work.error.needs_answer"
    consulta = _tarefa(0, "observacao_clinica")
    assert client.post(f"/api/trabalho/{consulta}/concluir", json={}).json()["detail"]["code"] == "web.work.error.needs_answer"
    feitas_antes = client.get("/api/trabalho").json()["resumo"]["feitas"]
    assert client.post(f"/api/trabalho/{atrasada}/concluir", json={}).status_code == 200
    assert client.post(f"/api/trabalho/{hoje}/cancelar").status_code == 200
    r = client.get("/api/trabalho").json()
    assert not _ids(r) & {hoje, atrasada}
    # Cancelada não conta como feita.
    assert not any(x["tarefa_id"] == hoje for x in r["feitas"])
    assert r["resumo"]["feitas"] == feitas_antes
    assert client.post(f"/api/trabalho/{hoje}/cancelar").json()["detail"]["code"] == "web.work.error.task_not_found"


def test_primeira_observacao_cancelada_nao_volta(client):
    aid = _internado("egua")
    client.post("/api/trabalho/gerar")
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM trabalho_diario WHERE animal_id = %s AND tipo = 'primeira_observacao'", (aid,))
            tid = cur.fetchone()[0]
            # Em atraso: não se cria outra no dia seguinte.
            cur.execute("UPDATE trabalho_diario SET data_tarefa = CURRENT_DATE - 2 WHERE id = %s", (tid,))
        conn.commit()
    client.post("/api/trabalho/gerar")
    assert _primeiras_observacoes(aid) == 1
    client.post(f"/api/trabalho/{tid}/cancelar")
    client.post("/api/trabalho/gerar")
    assert _primeiras_observacoes(aid) == 1


def test_saida_cancela_tarefas_menos_as_da_gestacao(client):
    aid = _internado("egua")
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM estadias WHERE animal_id = %s", (aid,))
            eid = cur.fetchone()[0]
            ids = {}
            for tipo in ("tratamento", "verificar_ovulacao", "diagnostico_gestacao", "parto_previsto"):
                cur.execute(
                    """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo)
                       VALUES (%s, %s, CURRENT_DATE + 3, %s, 'teste') RETURNING id""",
                    (aid, eid, tipo),
                )
                ids[tipo] = cur.fetchone()[0]
        conn.commit()
    p = client.get(f"/api/estadias/{eid}/pendentes").json()
    assert sum(p["tarefas"].values()) == 4 and p["inseminacoes_sem_resultado"] == []
    r = client.post(f"/api/estadias/{eid}/saida", json={"data_saida": date.today().isoformat(), "estado": "alta"})
    assert r.status_code == 200, r.text
    assert r.json()["tarefas_canceladas"] == 2
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT tipo, concluida, cancelada FROM trabalho_diario WHERE estadia_id = %s", (eid,))
            estado = {t: (c, x) for t, c, x in cur.fetchall()}
    assert estado["tratamento"] == estado["verificar_ovulacao"] == (True, True)
    assert estado["diagnostico_gestacao"] == estado["parto_previsto"] == (False, False)


def test_exportar_por_proprietario_e_dias(client):
    # Para o tratador: as éguas de um proprietário a ver amanhã e depois, com as em atraso no topo.
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("INSERT INTO dono (nome, ativo) VALUES (%s, TRUE) RETURNING id", (f"{PREFIXO}Casa",))
            dono = cur.fetchone()[0]
            ids = []
            for nome in ("Alfa", "Beta"):
                cur.execute("INSERT INTO animais (nome, tipo, ativo, dono_id) VALUES (%s, 'egua', TRUE, %s) RETURNING id", (f"{PREFIXO}{nome}", dono))
                ids.append(cur.fetchone()[0])
            amanha = date.today() + timedelta(days=1)
            for aid, dia, tipo, motivo, urg in (
                (ids[0], amanha, "tratamento", "Tratamento: PG 1×", "observacao"),
                (ids[1], amanha + timedelta(days=1), "observacao_clinica", "Próxima consulta: ver OE", "observacao"),
                (ids[1], date.today() - timedelta(days=2), "induzir", "Induzir — hCG às 20:00", "urgente"),
                (ids[0], amanha + timedelta(days=5), "tratamento", "Tratamento: Lavagem 1×", "observacao"),
            ):
                cur.execute(
                    "INSERT INTO trabalho_diario (animal_id, data_tarefa, tipo, motivo, urgencia) VALUES (%s, %s, %s, %s, %s)",
                    (aid, dia, tipo, motivo, urg),
                )
        conn.commit()
    params = {"inicio": amanha.isoformat(), "fim": (amanha + timedelta(days=1)).isoformat(), "dono_id": dono}
    r = client.get("/api/trabalho/exportar", params=params | {"formato": "xlsx"})
    assert r.status_code == 200 and "spreadsheetml" in r.headers["content-type"]
    from openpyxl import load_workbook
    import io

    texto = " | ".join(str(c.value) for ws in load_workbook(io.BytesIO(r.content)).worksheets for row in ws.iter_rows() for c in row if c.value)
    assert "PG" in texto and "Consulta" in texto and "Induzir 20:00" in texto  # a em atraso entra
    assert "Lavagem" not in texto  # fora dos dias pedidos
    # Só tratamentos.
    r = client.get("/api/trabalho/exportar", params=params | {"formato": "xlsx", "tipo": "tratamentos"})
    texto = " | ".join(str(c.value) for ws in load_workbook(io.BytesIO(r.content)).worksheets for row in ws.iter_rows() for c in row if c.value)
    assert "PG" in texto and "Consulta" not in texto and "Induzir" not in texto
    assert client.get("/api/trabalho/exportar", params=params | {"formato": "pdf"}).headers["content-type"].startswith("application/pdf")
    # Sem as em atraso.
    r = client.get("/api/trabalho/exportar", params=params | {"formato": "xlsx", "atrasadas": False})
    texto = " | ".join(str(c.value) for ws in load_workbook(io.BytesIO(r.content)).worksheets for row in ws.iter_rows() for c in row if c.value)
    assert "PG" in texto and "Induzir" not in texto
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE animais SET dono_id = NULL WHERE dono_id = %s", (dono,))
        conn.commit()



def test_tarefas_dizem_se_a_egua_esta_na_clinica_ou_externa(client):
    tid = _tarefa(0)
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT animal_id FROM trabalho_diario WHERE id = %s", (tid,))
            aid = cur.fetchone()[0]
        conn.commit()
    linha = lambda: next(x for x in client.get("/api/trabalho").json()["por_fazer"] if x["tarefa_id"] == tid)
    assert linha()["situacao"] is None
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("INSERT INTO dono (nome, ativo) VALUES (%s, TRUE) RETURNING id", (f"{PREFIXO}Dono",))
            dono = cur.fetchone()[0]
            cur.execute("UPDATE animais SET dono_id = %s WHERE id = %s", (dono, aid))
            cur.execute(
                """INSERT INTO estadias (tipo_registo, animal_id, dono_id, data_entrada, motivo, estado)
                   VALUES ('externo', %s, %s, CURRENT_DATE, 'inseminacao', 'externo')""",
                (aid, dono),
            )
        conn.commit()
    assert linha()["situacao"] == "externa"



def test_localizacao_da_egua_externa(client):
    # Ao criar a entrada externa fica com a morada do dono; muda-se na ficha; o mapa abre lá.
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO dono (nome, ativo, morada, codigo_postal, cidade) VALUES (%s, TRUE, 'Rua A 1', '7000-100', 'Évora') RETURNING id",
                (f"{PREFIXO}Dono2",),
            )
            dono = cur.fetchone()[0]
            cur.execute("INSERT INTO animais (nome, tipo, ativo, dono_id) VALUES (%s, 'egua', TRUE, %s) RETURNING id", (f"{PREFIXO}Ext", dono))
            aid = cur.fetchone()[0]
        conn.commit()
    r = client.post("/api/estadias", json={
        "animal_id": aid, "tipo_registo": "externo", "dono_id": dono,
        "data_entrada": date.today().isoformat(), "motivo": "inseminacao",
    })
    assert r.status_code in (200, 201), r.text
    loc = client.get(f"/api/animais/{aid}").json()["localizacao"]
    assert loc["texto"] == "Rua A 1, 7000-100 Évora" and "destination=Rua%20A%201" in loc["link"]
    eid = loc["estadia_id"]
    assert client.put(f"/api/estadias/{eid}/localizacao", json={"texto": "Herdade X", "mapa": "não é mapa"}).status_code == 422
    assert client.put(f"/api/estadias/{eid}/localizacao", json={"texto": "Herdade X", "mapa": "38.57, -7.91"}).status_code == 200
    loc = client.get(f"/api/animais/{aid}").json()["localizacao"]
    assert loc["texto"] == "Herdade X" and loc["link"].endswith("destination=38.57,-7.91")


def test_tratamento_feito_diz_quem_fez_e_entra_no_historial(client):
    tid = _tarefa(0, "tratamento")
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE trabalho_diario SET motivo = 'Tratamento: PG' WHERE id = %s RETURNING animal_id", (tid,))
            aid = cur.fetchone()[0]
            cur.execute("SELECT username FROM usuarios WHERE ativo AND username NOT LIKE %s LIMIT 1", (f"{PREFIXO}%",))
            outro = cur.fetchone()[0]
        conn.commit()
    r = client.post(f"/api/trabalho/{tid}/concluir", json={"feito_por": "nao-existe", "observacoes": "x"})
    assert r.json()["detail"]["code"] == "web.work.error.unknown_user"
    assert client.post(f"/api/trabalho/{tid}/concluir", json={"feito_por": outro, "observacoes": " IM no pescoço "}).status_code == 200
    h = client.get(f"/api/animais/{aid}/registos").json()["historico"]
    assert [(x["utilizador"], x["tratamento"]) for x in h] == [(outro, {"texto": "PG", "observacoes": "IM no pescoço"})]
