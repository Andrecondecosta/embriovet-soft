"""API nova (FastAPI): Estadias e visitas — contra a base de TESTE.

Cria animais e estadias próprios (prefixo `__api_test__`) e apaga-os no fim.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from modules.db import get_connection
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
            for t, col in (("registo_clinico", "animal_id"), ("inseminacoes", "animal_id_egua"), ("trabalho_diario", "animal_id")):
                cur.execute(f"DELETE FROM {t} WHERE {col} IN (SELECT id FROM animais WHERE nome LIKE %s)", (f"{PREFIXO}%",))
            cur.execute("DELETE FROM estadias WHERE animal_id IN (SELECT id FROM animais WHERE nome LIKE %s)", (f"{PREFIXO}%",))
            cur.execute("DELETE FROM animais WHERE nome LIKE %s", (f"{PREFIXO}%",))
            cur.execute("DELETE FROM alojamentos WHERE nome LIKE %s", (f"{PREFIXO}%",))
            cur.execute("DELETE FROM dono WHERE nome LIKE %s", (f"{PREFIXO}%",))
            cur.execute("DELETE FROM user_sessions WHERE username = %s", (username,))
            cur.execute("DELETE FROM usuarios WHERE username = %s", (username,))
        conn.commit()


@pytest.fixture
def base(client):
    """Um dono e um alojamento de teste."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("INSERT INTO dono (nome, ativo) VALUES (%s, TRUE) RETURNING id", (f"{PREFIXO}dono{uuid.uuid4().hex[:6]}",))
            dono = cur.fetchone()[0]
            cur.execute(
                "INSERT INTO alojamentos (tipo, nome, capacidade, ativo) VALUES ('box', %s, 1, TRUE) RETURNING id",
                (f"{PREFIXO}box{uuid.uuid4().hex[:6]}",),
            )
            aloj = cur.fetchone()[0]
        conn.commit()
    return {"dono": dono, "aloj": aloj}


def _nova(client, base, **extra):
    corpo = {
        "animal": {"nome": f"{PREFIXO}{uuid.uuid4().hex[:6]}", "tipo": "egua"},
        "tipo_registo": "estadia",
        "motivo": "inseminacao",
        "dono_id": base["dono"],
        "data_entrada": date.today().isoformat(),
        "alojamento_id": base["aloj"],
        **extra,
    }
    return client.post("/api/estadias", json=corpo)


def test_nova_estadia_com_animal_novo_e_saida(client, base):
    r = _nova(client, base)
    assert r.status_code == 201
    eid, aid = r.json()["id"], r.json()["animal_id"]

    inter = client.get("/api/estadias/internadas").json()
    linha = next(x for x in inter["itens"] if x["id"] == eid)
    assert linha["estado"] == "internado" and linha["animal_id"] == aid
    assert client.get("/api/estadias/internadas", params={"tipo_animal": "garanhao"}).json()["total"] == inter["total"]
    assert any(x["id"] == eid for x in client.get("/api/estadias/movimentos").json()["entram"])

    # O mesmo animal não pode ter duas estadias abertas.
    r = _nova(client, base, animal=None, animal_id=aid)
    assert r.json()["detail"]["code"] == "web.stays.error.already_open"

    # "Outro" exige observações; a saída não pode ser antes da entrada.
    hoje = date.today()
    r = client.post(f"/api/estadias/{eid}/saida", json={"data_saida": hoje.isoformat(), "estado": "sem_resultado"})
    assert r.json()["detail"]["code"] == "web.stays.error.exit_notes_required"
    r = client.post(f"/api/estadias/{eid}/saida", json={"data_saida": (hoje - timedelta(days=1)).isoformat(), "estado": "alta"})
    assert r.json()["detail"]["code"] == "web.stays.error.exit_before_entry"

    assert client.post(f"/api/estadias/{eid}/saida", json={"data_saida": hoje.isoformat(), "estado": "transferido"}).status_code == 200
    assert not any(x["id"] == eid for x in client.get("/api/estadias/internadas").json()["itens"])
    hist = client.get("/api/estadias/historico", params={"ano": hoje.year, "mes": hoje.month}).json()
    assert next(x for x in hist["itens"] if x["id"] == eid)["estado"] == "transferido"
    r = client.post(f"/api/estadias/{eid}/saida", json={"data_saida": hoje.isoformat(), "estado": "alta"})
    assert r.json()["detail"]["code"] == "web.stays.error.already_closed"


def test_saida_antes_do_ultimo_registo_pede_confirmacao(client, base):
    hoje = date.today()
    r = _nova(client, base, data_entrada=(hoje - timedelta(days=10)).isoformat())
    eid, aid = r.json()["id"], r.json()["animal_id"]
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("INSERT INTO registo_clinico (animal_id, estadia_id, data_registo) VALUES (%s, %s, %s)",
                        (aid, eid, hoje - timedelta(days=3)))
            cur.execute(
                """INSERT INTO inseminacoes (egua, garanhao, data_inseminacao, animal_id_egua, estadia_id, resultado)
                   VALUES ('x', 'y', %s, %s, %s, 'gestacao_confirmada')""",
                (hoje - timedelta(days=5), aid, eid),
            )
        conn.commit()
    p = client.get(f"/api/estadias/{eid}/pendentes").json()
    assert p["ultimo_registo"] == (hoje - timedelta(days=3)).isoformat() and p["gestante"] is True
    # Antes do último registo: pede confirmação (o dono pode tê-la levado sem avisar), não recusa.
    corpo = {"data_saida": (hoje - timedelta(days=4)).isoformat(), "estado": "gestante"}
    r = client.post(f"/api/estadias/{eid}/saida", json=corpo)
    assert r.status_code == 409 and r.json()["detail"] == {
        "code": "web.stays.confirm_exit", "params": {"registos": (hoje - timedelta(days=3)).strftime("%d/%m/%Y"), "faturados": 0}}
    assert client.post(f"/api/estadias/{eid}/saida", json={**corpo, "confirmar": True}).status_code == 200


def test_validacoes_nova(client, base):
    assert _nova(client, base, alojamento_id=None).json()["detail"]["code"] == "web.stays.error.housing_required"
    assert _nova(client, base, dono_id=None).json()["detail"]["code"] == "web.stays.error.owner_required"
    # O tipo (estadia/visita/externo) tem de vir sempre — nos garanhões o ecrã não o pré-escolhe.
    assert _nova(client, base, tipo_registo=None).json()["detail"]["code"] == "web.stays.error.kind_required"
    assert _nova(client, base, animal={"nome": " "}).json()["detail"]["code"] == "web.stays.error.animal_name_required"
    r = _nova(client, base, animal=None)
    assert r.json()["detail"]["code"] == "web.stays.error.animal_required"


def test_animal_repetido_do_mesmo_dono(client, base):
    nome = f"{PREFIXO}{uuid.uuid4().hex[:6]}"
    assert _nova(client, base, animal={"nome": nome}).status_code == 201
    r = _nova(client, base, animal={"nome": nome.upper()})
    assert r.json()["detail"]["code"] == "web.stays.error.animal_exists"


def test_visita_e_externo_sem_alojamento(client, base):
    assert _nova(client, base, tipo_registo="visita", alojamento_id=None).status_code == 201
    r = _nova(client, base, tipo_registo="externo")
    assert r.status_code == 201
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT estado, alojamento_id FROM estadias WHERE id = %s", (r.json()["id"],))
            assert cur.fetchone() == ("externo", None)


def test_pesquisa_animais(client, base):
    nome = f"{PREFIXO}Pesq{uuid.uuid4().hex[:6]}"
    _nova(client, base, animal={"nome": nome})
    r = client.get("/api/animais/pesquisa", params={"q": nome.lower()}).json()
    assert len(r) == 1 and r[0]["em_aberto"] == "estadia" and r[0]["dono_id"] == base["dono"]


def test_lista_de_todas_as_eguas(client, base):
    egua, garanhao = (f"{PREFIXO}Lista{uuid.uuid4().hex[:6]}" for _ in range(2))
    _nova(client, base, animal={"nome": egua})
    _nova(client, base, animal={"nome": garanhao, "tipo": "garanhao"}, motivo="colheita")
    r = {x["nome"]: x for x in client.get("/api/animais/eguas").json()}
    assert garanhao not in r
    assert r[egua]["em_aberto"] == "estadia" and r[egua]["tipo"] == "egua" and r[egua]["ultimo_registo"] is None


def test_lista_de_eguas_mostra_a_proxima_consulta(client, base):
    egua = f"{PREFIXO}Prox{uuid.uuid4().hex[:6]}"
    _nova(client, base, animal={"nome": egua})
    eguas = lambda: {x["nome"]: x for x in client.get("/api/animais/eguas").json()}  # noqa: E731
    animal_id = eguas()[egua]["id"]
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE trabalho_diario SET concluida = TRUE WHERE animal_id = %s AND tipo IN ('observacao_clinica', 'primeira_observacao')",
                (animal_id,),
            )
        conn.commit()
    assert eguas()[egua]["proxima_consulta"] is None
    dia = (date.today() + timedelta(days=3)).isoformat()
    assert client.put(f"/api/animais/{animal_id}/proxima-consulta", json={"data": dia}).status_code == 200
    assert eguas()[egua]["proxima_consulta"] == dia


@pytest.mark.parametrize(
    "tipo, motivo, ok",
    [
        ("egua", "colheita", False),  # a égua não faz colheita
        ("egua", "embriao", True),
        ("receptora", "inseminacao", False),  # a receptora só recebe embriões
        ("receptora", "colheita", False),
        ("receptora", "embriao", True),
        ("receptora", "diagnostico", True),
        ("garanhao", "colheita", True),
        ("garanhao", "tratamento", True),
        ("garanhao", "inseminacao", False),
        ("garanhao", "diagnostico", False),
    ],
)
def test_motivo_conforme_o_tipo(client, base, tipo, motivo, ok):
    r = _nova(client, base, animal={"nome": f"{PREFIXO}{uuid.uuid4().hex[:6]}", "tipo": tipo}, motivo=motivo)
    if ok:
        assert r.status_code == 201
    else:
        assert r.json()["detail"]["code"] == "web.stays.error.reason_not_allowed"


def test_receptora_fica_marcada_pelo_tipo(client, base):
    r = _nova(client, base, animal={"nome": f"{PREFIXO}{uuid.uuid4().hex[:6]}", "tipo": "receptora"}, motivo="embriao")
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT is_receptora FROM animais WHERE id = %s", (r.json()["animal_id"],))
            assert cur.fetchone()[0] is True


def test_box_cheia_e_garanhao_pedido(client, base):
    r = _nova(client, base, garanhao="Xaquiro")
    assert r.status_code == 201, r.text
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT garanhao FROM estadias WHERE id = %s", (r.json()["id"],))
            assert cur.fetchone()[0] == "Xaquiro"
    # A box (capacidade 1) já está ocupada: outra entrada nela é recusada.
    aloj = next(a for a in client.get("/api/estadias/opcoes").json()["alojamentos"] if a["id"] == base["aloj"])
    assert aloj["ocupados"] == 1
    r = _nova(client, base, animal={"nome": f"{PREFIXO}{uuid.uuid4().hex[:6]}", "tipo": "egua"})
    assert r.json()["detail"]["code"] == "web.stays.error.housing_full"


def test_clinica_sem_alojamentos(client, base):
    from modules.repositories.settings_repo import guardar_usar_alojamentos, usar_alojamentos

    assert client.get("/api/estadias/opcoes").json()["usar_alojamentos"] is True
    guardar_usar_alojamentos(False)
    try:
        assert client.get("/api/estadias/opcoes").json()["usar_alojamentos"] is False
        r = _nova(client, base, alojamento_id=None)
        assert r.status_code == 201, r.text
        with get_connection() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT alojamento_id FROM estadias WHERE id = %s", (r.json()["id"],))
                assert cur.fetchone()[0] is None
        # Mudar a opção é só para Administrador.
        assert client.put("/api/definicoes/alojamentos/uso", json={"usar": True}).status_code == 403
    finally:
        guardar_usar_alojamentos(True)
    assert usar_alojamentos() is True
