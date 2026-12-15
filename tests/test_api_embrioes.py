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
        """INSERT INTO usuarios (username, nome_completo, password_hash, nivel, ativo, must_change_password, acesso_faturacao)
           VALUES (%s, 'Teste API', %s, 'Gestor', TRUE, FALSE, 'editar')""",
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
    cont = _um("INSERT INTO contentores (codigo, ativo) VALUES (%s, TRUE) RETURNING id", (f"{P}C{uuid.uuid4().hex[:4]}",))[0]
    outro = _um("INSERT INTO dono (nome, ativo) VALUES (%s, TRUE) RETURNING id", (f"{P}outro{uuid.uuid4().hex[:6]}",))[0]
    yield {"c": c, "mae": mae, "nome_m": nome_m, "pai": nome_g, "dia_ins": dia_ins, "rec": rec, "cont": cont, "dono": dono, "outro": outro}
    sub = "SELECT id FROM animais WHERE nome LIKE %s"
    for sql in (
        f"DELETE FROM trabalho_diario WHERE animal_id IN ({sub})",
        f"DELETE FROM acompanhamento_inseminacao WHERE animal_id IN ({sub})",
        f"UPDATE inseminacoes SET transferencia_id = NULL WHERE animal_id_egua IN ({sub})",
        f"UPDATE transferencias_embriao SET embriao_id = NULL WHERE dadora_id IN ({sub})",
        f"DELETE FROM embrioes WHERE dadora_id IN ({sub})",
        f"DELETE FROM transferencias_embriao WHERE dadora_id IN ({sub})",
        f"DELETE FROM inseminacoes WHERE animal_id_egua IN ({sub})",
        f"DELETE FROM estadias WHERE animal_id IN ({sub})",
    ):
        _um(sql, (f"{P}%",))
    _um("DELETE FROM animais WHERE nome LIKE %s", (f"{P}%",))
    _um("DELETE FROM faturacao_linhas WHERE criado_por = %s", (username,))
    _um("DELETE FROM contentores WHERE codigo LIKE %s", (f"{P}%",))
    _um("DELETE FROM dono WHERE id = ANY(%s)", ([dono, outro],))
    _um("DELETE FROM user_sessions WHERE username = %s", (username,))
    _um("DELETE FROM usuarios WHERE username = %s", (username,))


def test_transferir_embriao_para_a_receptora(ctx):
    c, mae, rec = ctx["c"], ctx["mae"], ctx["rec"]
    url = f"/api/animais/{mae}/transferencia"
    p = c.get(url).json()
    assert p["dadora"]["inseminacao"]["garanhao"] == ctx["pai"] and p["dadora"]["tarefa"] is not None
    assert set(rec) <= {r["id"] for r in p["receptoras"]}
    # O estado reprodutivo da dadora mostra a TE marcada (não um DG calculado).
    assert estado_reprodutivo([mae])[mae]["marcado"] == {"tipo": "TE", "data": date.today().isoformat()}

    dia_dg = date.today() + timedelta(days=6)
    assert c.post(url, json={"embrioes": [{"receptora_id": mae, "data_diagnostico": dia_dg.isoformat()}]}).status_code == 422
    congelados = [
        {"contentor_id": ctx["cont"], "canister": 3, "andar": 1, "estagio": "morula", "grau": 2},
        {"contentor_id": ctx["cont"], "canister": 3, "andar": 2, "dono_id": ctx["outro"]},
    ]
    r = c.post(url, json={"congelados": congelados, "embrioes": [{"receptora_id": rec[0], "data_diagnostico": dia_dg.isoformat(), "dono_id": ctx["outro"],
                                                         "estagio": "blastocisto", "grau": 1}]})
    assert r.status_code == 200, r.text

    # Receptora sem entrada: abre-se uma visita (embrião); o embrião fica com a
    # data da inseminação da dadora e o DG no dia escolhido.
    assert _um("SELECT tipo_registo, motivo FROM estadias WHERE animal_id = %s AND data_saida IS NULL", (rec[0],)) == ("visita", "embriao")
    dia, tid, fresco, dono = _um("SELECT data_inseminacao, transferencia_id, fresco, dono_id FROM inseminacoes WHERE animal_id_egua = %s", (rec[0],))
    # O embrião transferido é do proprietário escolhido (não o da dadora).
    assert dia == ctx["dia_ins"] and tid is not None and fresco is True and dono == ctx["outro"]
    assert _um("SELECT data_tarefa FROM trabalho_diario WHERE animal_id = %s AND tipo = 'diagnostico_gestacao' AND NOT concluida", (rec[0],))[0] == dia_dg
    # A dadora: a transferência fica feita, a inseminação fecha, falta a próxima consulta.
    assert _um("SELECT COUNT(*) FROM trabalho_diario WHERE animal_id = %s AND tipo = 'transferencia_embriao' AND NOT concluida", (mae,))[0] == 0
    assert c.get(f"/api/animais/{mae}/proxima-consulta").json()["falta"] is True
    estado = estado_reprodutivo([mae, rec[0]])
    assert estado[mae]["resultado"] == "falhou"
    assert estado[mae]["transferencia"] == {"data": date.today().isoformat(), "transferido": True, "congelados": 2}
    assert estado[rec[0]]["embriao"] == f"{ctx['nome_m']} × {ctx['pai']}"
    assert estado[rec[0]]["marcado"] == {"tipo": "DG", "data": dia_dg.isoformat()}
    # No diário clínico da receptora aparece como embrião (a mãe).
    hist = c.get(f"/api/animais/{rec[0]}/registos").json()["historico"]
    assert hist[0]["inseminacao"]["embriao_mae"] == ctx["nome_m"]
    # No da dadora aparece a transferência: para que receptora, o DG e os congelados.
    tr = next(h["transferencia"] for h in c.get(f"/api/animais/{mae}/registos").json()["historico"] if h.get("transferencia"))
    assert tr["transferido"] is True and tr["congelados"] == 2
    assert tr["receptoras"][0]["data_diagnostico"] == dia_dg.isoformat() and tr["receptoras"][0]["resultado"] == "pendente"
    # O estágio e o grau do embrião transferido (na dadora e na receptora).
    assert (tr["receptoras"][0]["estagio"], tr["receptoras"][0]["grau"]) == ("blastocisto", 1)
    ins = c.get(f"/api/animais/{rec[0]}/registos").json()["historico"][0]["inseminacao"]
    assert (ins["embriao_estagio"], ins["embriao_grau"]) == ("blastocisto", 1)


    # Os congelados: cada um no seu lugar e com o seu dono; aparecem no contentor.
    emb = {e["canister"] * 10 + e["andar"]: e for e in c.get("/api/embrioes").json() if e["dadora_id"] == mae}
    assert emb[31]["proprietario"] and emb[32]["dono_id"] == ctx["outro"] and emb[31]["dono_id"] == ctx["dono"]
    assert emb[31]["mae"] == ctx["nome_m"] and emb[31]["pai"] == ctx["pai"] and emb[31]["estado"] == "congelado"
    assert (emb[31]["estagio"], emb[31]["grau"]) == ("morula", 2) and emb[32]["estagio"] is None
    stock = c.get(f"/api/mapa/contentores/{ctx['cont']}/stock").json()
    assert {e["id"] for e in stock["embrioes"]} == {emb[31]["id"], emb[32]["id"]}
    # O contentor com embriões não se apaga.
    assert c.delete(f"/api/mapa/contentores/{ctx['cont']}").json()["detail"]["code"] == "web.map.error.has_embryos"

    # Inovulação na outra receptora com um congelado: sai do contentor e segue
    # como transferência (a idade do embrião conta; DG no dia escolhido).
    url_ino = f"/api/animais/{rec[1]}/inovulacao"
    assert c.post(url_ino, json={"embriao_id": emb[32]["id"], "data_diagnostico": date.today().isoformat()}).status_code == 422
    assert c.post(url_ino, json={"embriao_id": emb[32]["id"], "data_diagnostico": dia_dg.isoformat()}).status_code == 200
    assert c.post(url_ino, json={"embriao_id": emb[32]["id"], "data_diagnostico": dia_dg.isoformat()}).json()["detail"]["code"] == "web.embryo.error.used"
    dia, dono = _um("SELECT data_inseminacao, dono_id FROM inseminacoes WHERE animal_id_egua = %s", (rec[1],))
    assert dia == date.today() - (date.today() - ctx["dia_ins"]) and dono == ctx["outro"]
    assert [e["id"] for e in c.get("/api/embrioes").json() if e["dadora_id"] == mae] == [emb[31]["id"]]
    assert estado_reprodutivo([rec[1]])[rec[1]]["embriao"] == f"{ctx['nome_m']} × {ctx['pai']}"


def test_sem_embriao(ctx):
    c, mae = ctx["c"], ctx["mae"]
    url = f"/api/animais/{mae}/transferencia"
    assert c.post(url, json={}).status_code == 200
    assert estado_reprodutivo([mae])[mae]["transferencia"]["transferido"] is False
    tr = next(h["transferencia"] for h in c.get(f"/api/animais/{mae}/registos").json()["historico"] if h.get("transferencia"))
    assert tr["transferido"] is False and tr["receptoras"] == []
    assert _um("SELECT COUNT(*) FROM inseminacoes WHERE transferencia_id IS NOT NULL AND animal_id_egua = ANY(%s)", (ctx["rec"],))[0] == 0


def test_embrioes_congelados_faturam_embrioes_x_dias(ctx):
    c, mae = ctx["c"], ctx["mae"]
    congelados = [{"contentor_id": ctx["cont"], "canister": 1, "andar": 1, "dono_id": ctx["outro"]} for _ in range(2)]
    assert c.post(f"/api/animais/{mae}/transferencia", json={"congelados": congelados}).status_code == 200
    hoje = date.today()
    fim = hoje + timedelta(days=9)  # pode faturar-se para a frente (aluguer de espaço)
    q = {"inicio": hoje.isoformat(), "fim": fim.isoformat(), "tipo": "embriao", "dono_id": ctx["outro"]}
    linhas = c.get("/api/faturacao/por-faturar", params=q).json()
    assert len(linhas) == 2 and all(l["dias"] == 10 and l["quantidade"] == 10 and l["tipo"] == "embriao" for l in linhas)
    assert linhas[0]["descricao"].startswith(f"Embrião {ctx['nome_m']} × {ctx['pai']}")
    fatura = {"dono_id": ctx["outro"], "fatura_numero": f"{P}F1", "fatura_data": hoje.isoformat(),
              "linhas": [{"tipo": "embriao", "ref_id": l["ref_id"], "inicio": l["inicio"], "fim": l["fim"]} for l in linhas]}
    assert c.post("/api/faturacao/faturar", json={"faturas": [fatura]}).json() == {"linhas": 2}
    assert c.get("/api/faturacao/por-faturar", params=q).json() == []
    # Inovulado sai do contentor: conta até esse dia (inclusive).
    emb = next(e for e in c.get("/api/embrioes").json() if e["dadora_id"] == mae)
    assert c.post(f"/api/animais/{ctx['rec'][0]}/inovulacao", json={"embriao_id": emb["id"], "data_diagnostico": fim.isoformat()}).status_code == 200
    depois = {"inicio": (fim + timedelta(days=1)).isoformat(), "fim": (fim + timedelta(days=5)).isoformat(), "tipo": "embriao", "dono_id": ctx["outro"]}
    assert len(c.get("/api/faturacao/por-faturar", params=depois).json()) == 1


def test_estadia_da_receptora_paga_pelo_dono_do_embriao(ctx):
    c, mae, rec = ctx["c"], ctx["mae"], ctx["rec"][0]
    hoje = date.today()
    d = lambda n: (hoje - timedelta(days=n)).isoformat()  # noqa: E731
    # A receptora está na clínica há 12 dias, na conta do dono dela.
    _um(
        """INSERT INTO estadias (tipo_registo, animal_id, dono_id, data_entrada, motivo, estado)
           VALUES ('estadia', %s, %s, %s, 'embriao', 'internado')""",
        (rec, ctx["dono"], hoje - timedelta(days=12)),
    )
    corpo = {"embrioes": [{"receptora_id": rec, "data_diagnostico": (hoje + timedelta(days=6)).isoformat(), "dono_id": ctx["outro"]}]}
    assert c.post(f"/api/animais/{mae}/transferencia", json=corpo).status_code == 200
    # Como se a transferência fosse há 10 dias e o DG negativo há 3.
    _um("UPDATE transferencias_embriao SET data_transferencia = %s WHERE receptora_id = %s", (hoje - timedelta(days=10), rec))
    _um(
        """UPDATE inseminacoes SET resultado = 'falhou', data_resultado = %s
           WHERE operation_id = (SELECT operation_id_receptora FROM transferencias_embriao WHERE receptora_id = %s)""",
        (hoje - timedelta(days=3), rec),
    )
    linhas = c.get("/api/faturacao/por-faturar", params={"inicio": d(12), "fim": d(0), "tipo": "estadia"}).json()
    meus = sorted((l["dono_id"], l["inicio"], l["fim"]) for l in linhas if l["animal"].startswith(P) and l["descricao"].split(" · ")[0] in {
        r["nome"] for r in c.get(f"/api/animais/{mae}/transferencia").json()["receptoras"] if r["id"] == rec})
    assert meus == sorted([
        (ctx["dono"], d(12), d(11)),  # antes do embrião: o dono da receptora
        (ctx["outro"], d(10), d(3)),  # com o embrião (o dia do DG negativo ainda conta)
        (ctx["dono"], d(2), d(0)),  # depois do negativo: volta ao dono antigo
    ])
    # Faturar a parte do dono do embrião (só ele).
    fatura = {"dono_id": ctx["outro"], "fatura_numero": f"{P}E1", "fatura_data": d(0),
              "linhas": [{"tipo": "estadia", "ref_id": l["ref_id"], "inicio": l["inicio"], "fim": l["fim"]}
                         for l in linhas if l["dono_id"] == ctx["outro"]]}
    assert c.post("/api/faturacao/faturar", json={"faturas": [fatura]}).json() == {"linhas": 1}


def test_receber_embrioes_de_fora_enviar_descartar_e_inovular(ctx):
    c, rec = ctx["c"], ctx["rec"][1]
    hoje = date.today()
    mae_fora = f"{P}MaeFora{uuid.uuid4().hex[:4]}"
    lugar = {"contentor_id": ctx["cont"], "canister": 5, "andar": 2}
    corpo = {"dono_id": ctx["outro"], "mae_nome": mae_fora, "pai_nome": ctx["pai"], "data_congelacao": (hoje - timedelta(days=400)).isoformat(),
             "data_entrada": (hoje - timedelta(days=5)).isoformat(), "origem": "Clínica X", "estagio": "blastocisto", "grau": 1,
             "dia_embriao": 7, "embrioes": [lugar] * 3}
    assert c.post("/api/embrioes/receber", json={**corpo, "mae_nome": None}).json()["detail"]["code"] == "web.embryo.error.mother"
    assert c.post("/api/embrioes/receber", json={**corpo, "data_entrada": (hoje + timedelta(days=1)).isoformat()}).status_code == 422
    assert c.post("/api/embrioes/receber", json=corpo).json() == {"recebidos": 3}
    meus = [e for e in c.get("/api/embrioes").json() if e["mae"] == mae_fora]
    assert len(meus) == 3 and meus[0]["origem"] == "Clínica X" and meus[0]["estagio"] == "blastocisto" and meus[0]["dia_embriao"] == 7
    # Faturação: conta a partir do dia em que chegaram (não da congelação).
    q = {"inicio": (hoje - timedelta(days=30)).isoformat(), "fim": hoje.isoformat(), "tipo": "embriao", "dono_id": ctx["outro"]}
    linhas = [l for l in c.get("/api/faturacao/por-faturar", params=q).json() if l["ref_id"] in {e["id"] for e in meus}]
    assert len(linhas) == 3 and all(l["inicio"] == (hoje - timedelta(days=5)).isoformat() and l["dias"] == 6 for l in linhas)

    a, b, x = (e["id"] for e in meus)
    # Enviar exige destino; descartar exige motivo.
    assert c.post("/api/embrioes/saida", json={"ids": [a], "tipo": "enviado"}).json()["detail"]["code"] == "web.embryo.error.destination"
    assert c.post("/api/embrioes/saida", json={"ids": [b], "tipo": "descartado"}).json()["detail"]["code"] == "web.embryo.error.reason"
    assert c.post("/api/embrioes/saida", json={"ids": [a], "tipo": "enviado", "destino": "Dono (devolvido)"}).status_code == 200
    assert c.post("/api/embrioes/saida", json={"ids": [b], "tipo": "descartado", "motivo": "Degenerado"}).status_code == 200
    assert c.post("/api/embrioes/saida", json={"ids": [a], "tipo": "descartado", "motivo": "x"}).json()["detail"]["code"] == "web.embryo.error.used"
    assert [e["id"] for e in c.get("/api/embrioes").json() if e["mae"] == mae_fora] == [x]
    mov = {(m["embriao_id"], m["tipo"]) for m in c.get("/api/embrioes/movimentos").json()}
    assert {(a, "recebido"), (a, "enviado"), (b, "descartado")} <= mov

    # Inovular o recebido (mãe de fora): a idade é o dia indicado (D7).
    dia_dg = hoje + timedelta(days=7)
    assert c.post(f"/api/animais/{rec}/inovulacao", json={"embriao_id": x, "data_diagnostico": dia_dg.isoformat()}).status_code == 200
    assert _um("SELECT data_inseminacao FROM inseminacoes WHERE animal_id_egua = %s", (rec,))[0] == hoje - timedelta(days=7)
    assert estado_reprodutivo([rec])[rec]["embriao"] == f"{mae_fora} × {ctx['pai']}"
    hist = c.get(f"/api/animais/{rec}/registos").json()["historico"]
    assert hist[0]["inseminacao"]["embriao_mae"] == mae_fora
    # Embriões de fora apagam-se no fim (sem dadora na app).
    _um("UPDATE inseminacoes SET transferencia_id = NULL WHERE animal_id_egua = %s", (rec,))
    _um("DELETE FROM transferencias_embriao WHERE mae_nome = %s", (mae_fora,))
    _um("DELETE FROM embrioes WHERE mae_nome = %s", (mae_fora,))
