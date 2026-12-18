"""API nova (FastAPI): registo clínico das éguas (desenho OE/OD/UT/CER,
DG, TX) — contra a base de TESTE. Apaga tudo o que cria."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from modules.db import get_connection
from modules.services.auth_service import criar_hash_password

P = "__api_test__"


def _exec(sql, params=()):
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            row = cur.fetchone() if cur.description else None
        conn.commit()
    return row


def _todas(sql, params=()):
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            return cur.fetchall()


@pytest.fixture
def ctx():
    username = f"{P}{uuid.uuid4().hex[:8]}"
    _exec(
        """INSERT INTO usuarios (username, nome_completo, password_hash, nivel, ativo, must_change_password)
           VALUES (%s, 'Teste API', %s, 'Gestor', TRUE, FALSE)""",
        (username, criar_hash_password("segredo123")),
    )
    c = TestClient(app)
    assert c.post("/api/auth/login", json={"username": username, "password": "segredo123"}).status_code == 200
    dono = _exec("INSERT INTO dono (nome, ativo) VALUES (%s, TRUE) RETURNING id", (f"{P}d{uuid.uuid4().hex[:6]}",))[0]

    def animal(tipo="egua", estadia=True, tarefa="observacao_clinica"):
        aid = _exec("INSERT INTO animais (nome, tipo, dono_id, ativo) VALUES (%s, %s, %s, TRUE) RETURNING id", (f"{P}{uuid.uuid4().hex[:6]}", tipo, dono))[0]
        if estadia:
            eid = _exec(
                """INSERT INTO estadias (tipo_registo, animal_id, dono_id, data_entrada, motivo, estado, garanhao)
                   VALUES ('visita', %s, %s, CURRENT_DATE, 'inseminacao', 'visitante', 'Zeus') RETURNING id""",
                (aid, dono),
            )[0]
            _exec(
                """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo, urgencia)
                   VALUES (%s, %s, CURRENT_DATE, %s, 'teste', 'hoje')""",
                (aid, eid, tarefa),
            )
        return aid

    yield {"c": c, "animal": animal}
    sub = "SELECT id FROM animais WHERE nome LIKE %s"
    for sql in (
        f"DELETE FROM diagnosticos_gestacao WHERE animal_id IN ({sub})",
        f"DELETE FROM inseminacoes WHERE animal_id_egua IN ({sub})",
        f"DELETE FROM acompanhamento_inseminacao WHERE animal_id IN ({sub})",
        f"DELETE FROM registo_clinico WHERE animal_id IN ({sub})",
        f"DELETE FROM trabalho_diario WHERE animal_id IN ({sub})",
        f"DELETE FROM estadias WHERE animal_id IN ({sub})",
    ):
        _exec(sql, (f"{P}%",))
    _exec("DELETE FROM opcoes_clinicas WHERE valor LIKE %s", (f"{P}%",))
    _exec("DELETE FROM animais WHERE nome LIKE %s", (f"{P}%",))
    _exec("DELETE FROM dono WHERE id = %s", (dono,))
    _exec("DELETE FROM user_sessions WHERE username = %s", (username,))
    _exec("DELETE FROM usuarios WHERE username = %s", (username,))


def _registo(**dados):
    return {"data_registo": datetime.now().isoformat(timespec="minutes"), "dados": dados, "prioritario": False}


def test_registar_e_historico(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    lista = c.get(f"/api/animais/{aid}/registos").json()
    assert lista["historico"] == [] and lista["pede"] == {"ovulacao": False, "dg": False}
    assert lista["garanhao"] == "Zeus" and lista["estadia_ativa"] is True

    r = c.post(
        f"/api/animais/{aid}/registos",
        json=_registo(
            OE={"foliculos": [{"tamanho": 35, "achados": ["OV"]}, {"tamanho": 20}], "comentario": " ok "},
            UT={"edema": 2, "liquido": 1},
            CER={"grau": 2},
        ),
    )
    assert r.status_code == 201, r.text
    # Concluiu a tarefa de hoje, como o registo antigo.
    assert r.json()["tarefas_concluidas"] == 1

    lista = c.get(f"/api/animais/{aid}/registos").json()
    h = lista["historico"][0]
    assert h["dados"]["OE"]["foliculos"][0] == {"tamanho": 35, "achados": ["OV"]}
    assert h["dados"]["OE"]["comentario"] == "ok"

    # Corrigir e apagar.
    rid = h["id"]
    assert c.put(f"/api/animais/{aid}/registos/{rid}", json=_registo(CER={"grau": 3})).status_code == 200
    assert c.get(f"/api/animais/{aid}/registos").json()["historico"][0]["dados"] == {"CER": {"grau": 3}}
    assert c.delete(f"/api/animais/{aid}/registos/{rid}").status_code == 200
    assert c.get(f"/api/animais/{aid}/registos").json()["historico"] == []


def test_tratamento_marca_tarefas_e_guarda_opcoes(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    outro = f"{P}Amicacina"
    inducao = (datetime.now() + timedelta(days=2)).replace(hour=20, minute=0, second=0, microsecond=0)
    r = c.post(
        f"/api/animais/{aid}/registos",
        json=_registo(
            TX={
                "ocitocina": {"vezes": 2, "hora": "8h"},
                "infusao": {"ab": ["Genta"], "abOutro": outro},
                "inducao": {"data": inducao.isoformat()},
                "marcar": {"dias": "2"},
            }
        ),
    )
    # Próxima toma daqui a 2 dias + induzir (indução marcada para daqui a 2 dias) + inseminar 24 h depois.
    assert r.json()["tarefas_criadas"] == 3
    tarefas = _todas("SELECT data_tarefa, motivo FROM trabalho_diario WHERE animal_id = %s AND tipo = 'tratamento' ORDER BY id", (aid,))
    hoje = date.today()
    assert [t[0] for t in tarefas] == [hoje + timedelta(days=2)]  # intervalo, não dias seguidos
    assert "Ocitocina 2× 8h" in tarefas[0][1] and "Genta" in tarefas[0][1]
    # A indução deixa a tarefa "inseminar" para o dia seguinte (passagem de turno).
    ins = _todas("SELECT data_tarefa, motivo FROM trabalho_diario WHERE animal_id = %s AND tipo = 'inseminar'", (aid,))
    assert ins == [(inducao.date() + timedelta(days=1), f"Inseminar — indução a {inducao:%d/%m} 20:00")]
    # A indução está marcada para outro dia: nesse dia aparece "Induzir", urgente.
    ind = _todas("SELECT data_tarefa, motivo, urgencia FROM trabalho_diario WHERE animal_id = %s AND tipo = 'induzir'", (aid,))
    assert ind == [(inducao.date(), "Induzir — às 20:00", "urgente")]
    lista = c.get(f"/api/animais/{aid}/registos").json()
    assert outro in lista["antibioticos"]
    assert lista["tratamentos_anteriores"][0]["texto"].startswith("Ocitocina 2× 8h")


def test_ver_a_egua_antes_do_dia_fecha_a_proxima_observacao(ctx):
    # Passou à porta do cliente na quarta: a observação de quinta fica feita,
    # a seguinte (e o tratamento marcado) não.
    c, aid = ctx["c"], ctx["animal"](tarefa="tratamento")
    _exec("UPDATE trabalho_diario SET data_tarefa = CURRENT_DATE + 1 WHERE animal_id = %s", (aid,))
    eid = _todas("SELECT id FROM estadias WHERE animal_id = %s", (aid,))[0][0]
    for dias in (1, 4):
        _exec(
            """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo, urgencia)
               VALUES (%s, %s, CURRENT_DATE + %s, 'observacao_clinica', 'teste', 'observacao')""",
            (aid, eid, dias),
        )
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 2}))
    assert r.status_code == 201, r.text
    assert r.json()["tarefas_concluidas"] == 1
    estado = _todas(
        "SELECT tipo, data_tarefa - CURRENT_DATE, concluida FROM trabalho_diario WHERE animal_id = %s ORDER BY data_tarefa, tipo", (aid,)
    )
    assert estado == [("observacao_clinica", 1, True), ("tratamento", 1, False), ("observacao_clinica", 4, False)]


def test_registo_nao_fecha_tarefa_inseminar(ctx):
    # A égua tem hoje "Inseminar": um exame qualquer não a dá por inseminada.
    c, aid = ctx["c"], ctx["animal"](tarefa="inseminar")
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 2}))
    assert r.status_code == 201, r.text
    assert r.json()["tarefas_concluidas"] == 0
    assert _todas("SELECT concluida FROM trabalho_diario WHERE animal_id = %s AND tipo = 'inseminar'", (aid,)) == [(False,)]


def test_prioritario_passa_proxima_tarefa_a_urgente(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    corpo = _registo(TX={"lavagem": 1, "marcar": {"dias": "1"}})
    corpo["prioritario"] = True
    c.post(f"/api/animais/{aid}/registos", json=corpo)
    assert _todas("SELECT urgencia FROM trabalho_diario WHERE animal_id = %s AND concluida = FALSE", (aid,)) == [("urgente",)]


def test_validacoes(ctx):
    c = ctx["c"]
    aid = ctx["animal"]()
    assert c.post(f"/api/animais/{aid}/registos", json=_registo()).json()["detail"]["code"] == "web.registo.error.empty"
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(TX={"pg": 1, "marcar": {"dias": "agenda"}}))
    assert r.json()["detail"]["code"] == "web.registo.error.agenda_date"
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(OE={"foliculos": [{"tamanho": 80}]})).status_code == 422
    # Sem tamanho só com alguma opção marcada (NS, OV, FH, MF, CL).
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(OE={"foliculos": [{"achados": []}]})).status_code == 422
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(OE={"foliculos": [{"achados": ["OV"]}, {"achados": ["NS"]}]}, OD={"foliculos": [{"achados": ["MF"]}]}))
    assert r.status_code == 201, r.text
    assert c.get(f"/api/animais/{aid}/registos").json()["historico"][0]["dados"]["OD"]["foliculos"] == [{"achados": ["MF"]}]
    sem = ctx["animal"](estadia=False)
    assert c.post(f"/api/animais/{sem}/registos", json=_registo(CER={"grau": 1})).json()["detail"]["code"] == "web.animal.error.no_active_stay"
    gar = ctx["animal"](tipo="garanhao")
    assert c.get(f"/api/animais/{gar}/registos").json()["detail"]["code"] == "web.animal.error.no_diary_stallion"


def test_dg_sem_inseminacao_fica_so_registado(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Positivo")).json()["resultado"] == "sem_inseminacao"


def _inseminada_ha(aid, dias):
    """Inseminação (uma operação) feita há `dias` dias."""
    op = str(uuid.uuid4())
    eid = _exec("SELECT id FROM estadias WHERE animal_id = %s", (aid,))[0]
    _exec(
        """INSERT INTO inseminacoes (garanhao, data_inseminacao, egua, palhetas_gastas, operation_id, animal_id_egua, estadia_id, resultado)
           VALUES ('Zeus', %s, 'x', 1, %s::uuid, %s, %s, 'pendente')""",
        (date.today() - timedelta(days=dias), op, aid, eid),
    )
    return op


def test_ovulacao_obrigatoria_com_tarefa_d1(ctx):
    c, aid = ctx["c"], ctx["animal"](tarefa="verificar_ovulacao")
    assert c.get(f"/api/animais/{aid}/registos").json()["pede"] == {"ovulacao": True, "dg": False}
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 1}))
    assert r.json()["detail"]["code"] == "web.registo.error.ovulation_required"
    # Responde-se com os ovários: OV marcado = ovulou.
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(OD={"foliculos": [{"achados": ["OV"]}]}))
    assert r.status_code == 201 and r.json()["tarefas_concluidas"] == 1
    # Registos antigos com OVU continuam a valer.
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(OVU={"ovulacao": "talvez", "fh": "nao"})).status_code == 422


def test_exportacao_tira_a_ovulacao_dos_ovarios():
    from scripts.exportar_eventos import _ovulacao

    assert _ovulacao({"OE": {"foliculos": [{"tamanho": 30}]}, "OD": {"foliculos": [{"achados": ["OV", "FH"]}]}}) == ["sim", "sim"]
    assert _ovulacao({"OE": {"foliculos": [{"tamanho": 30, "achados": ["CL"]}]}}) == ["nao", "nao"]
    assert _ovulacao({"UT": {"edema": 1, "liquido": 0}}) == [None, None]
    assert _ovulacao({"OVU": {"ovulacao": "nao_avaliado", "fh": "nao"}}) == ["nao_avaliado", "nao"]


def test_dg_obrigatorio_com_tarefa_e_guardado_por_etapa(ctx):
    c, aid = ctx["c"], ctx["animal"](tarefa="diagnostico_gestacao")
    op = _inseminada_ha(aid, 14)
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 2}))
    assert r.json()["detail"]["code"] == "web.registo.error.dg_required"
    exame = datetime.now().replace(second=0, microsecond=0)
    corpo = _registo(DG="Positivo")
    corpo["data_registo"] = exame.isoformat()
    assert c.post(f"/api/animais/{aid}/registos", json=corpo).json()["resultado"] == "registado"
    diag = _todas("SELECT operation_id::text, etapa, resultado, data_exame FROM diagnosticos_gestacao WHERE animal_id = %s", (aid,))
    assert diag == [(op, "D+14", "positivo", exame)]
    assert _exec("SELECT resultado FROM inseminacoes WHERE operation_id = %s::uuid", (op,))[0] == "gestacao_confirmada"


def test_d45_depois_de_positivo_e_sem_exame(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    op = _inseminada_ha(aid, 45)
    _exec("UPDATE inseminacoes SET resultado = 'gestacao_confirmada' WHERE operation_id = %s::uuid", (op,))
    # Perda embrionária: negativo no D+45 depois de positivo no D+14.
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Sem exame")).json()["resultado"] == "registado"
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Negativo")).json()["resultado"] == "registado"
    diag = _todas("SELECT etapa, resultado FROM diagnosticos_gestacao WHERE animal_id = %s ORDER BY id", (aid,))
    assert diag == [("D+45", "sem_exame"), ("D+45", "negativo")]
    assert _exec("SELECT resultado FROM inseminacoes WHERE operation_id = %s::uuid", (op,))[0] == "falhou"


def test_dg_nao_reescreve_inseminacao_fechada(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    op = _inseminada_ha(aid, 30)
    eid = _exec("SELECT id FROM estadias WHERE animal_id = %s", (aid,))[0]
    _exec("UPDATE inseminacoes SET resultado = 'falhou' WHERE operation_id = %s::uuid", (op,))
    _exec("INSERT INTO acompanhamento_inseminacao (estadia_id, animal_id, resultado) VALUES (%s, %s, 'falhou')", (eid, aid))
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Positivo")).json()["resultado"] == "sem_inseminacao"
    assert _exec("SELECT resultado FROM inseminacoes WHERE operation_id = %s::uuid", (op,))[0] == "falhou"
    assert _todas("SELECT id FROM diagnosticos_gestacao WHERE animal_id = %s", (aid,)) == []


def test_resultado_na_ficha_com_data_do_exame(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    op = _inseminada_ha(aid, 30)
    dia = date.today() - timedelta(days=2)  # 1.º diagnóstico, feito tarde: continua a ser D+14
    r = c.post(f"/api/animais/{aid}/resultado", json={"op_key": op, "resultado": "inconclusivo", "data_exame": dia.isoformat()})
    assert r.status_code == 200, r.text
    r = c.post(f"/api/animais/{aid}/resultado", json={"op_key": op, "resultado": "positivo", "data_exame": dia.isoformat()})
    assert r.json()["resultado"] == "gestacao_confirmada"
    diag = _todas("SELECT etapa, resultado, data_exame::date FROM diagnosticos_gestacao WHERE animal_id = %s ORDER BY id", (aid,))
    assert diag == [("D+14", "inconclusivo", dia), ("D+14", "positivo", dia)]
    # Depois de positivo ainda se pode registar (confirmações seguintes).
    assert c.get(f"/api/animais/{aid}/reprodutivo").json()["inseminacoes"][0]["pode_resultado"] is True
    futuro = (date.today() + timedelta(days=1)).isoformat()
    r = c.post(f"/api/animais/{aid}/resultado", json={"op_key": op, "resultado": "positivo", "data_exame": futuro})
    assert r.json()["detail"]["code"] == "web.animal.error.result_bad_date"


def test_registo_fecha_observacoes_em_atraso_mas_nao_tratamentos(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    eid = _exec("SELECT id FROM estadias WHERE animal_id = %s", (aid,))[0]
    for tipo in ("observacao_clinica", "tratamento", "verificar_ovulacao"):
        _exec(
            """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo)
               VALUES (%s, %s, CURRENT_DATE - 3, %s, 'atraso')""",
            (aid, eid, tipo),
        )
    # D+1 em atraso: a ovulação também é pedida.
    assert c.get(f"/api/animais/{aid}/registos").json()["pede"]["ovulacao"] is True
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(OE={"foliculos": [{"tamanho": 35, "achados": ["OV"]}]}))
    assert r.status_code == 201, r.text
    abertas = _todas("SELECT tipo FROM trabalho_diario WHERE animal_id = %s AND concluida = FALSE", (aid,))
    assert abertas == [("tratamento",)]


def test_exame_ao_dia_16_depois_de_positivo_nao_e_d28(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    op = _inseminada_ha(aid, 16)
    _exec("UPDATE inseminacoes SET resultado = 'gestacao_confirmada' WHERE operation_id = %s::uuid", (op,))
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Positivo")).json()["resultado"] == "registado"
    assert _todas("SELECT etapa FROM diagnosticos_gestacao WHERE animal_id = %s", (aid,)) == [("D+14",)]
    # O ecrã continua a mostrar o D+28 como próxima etapa.
    assert c.get(f"/api/animais/{aid}/reprodutivo").json()["inseminacoes"][0]["etapa"] == "D+28"


def test_inconclusivo_repete_no_maximo_3_vezes(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    _inseminada_ha(aid, 22)
    # Exames inconclusivos nos dias 14, 16, 18, 20 e 22 (cada um no dia da repetição marcada).
    for atras in (8, 6, 4, 2, 0):
        corpo = _registo(DG="Inconclusivo")
        corpo["data_registo"] = (datetime.now() - timedelta(days=atras)).isoformat(timespec="minutes")
        assert c.post(f"/api/animais/{aid}/registos", json=corpo).status_code == 201
    repetir = _todas("SELECT concluida FROM trabalho_diario WHERE animal_id = %s AND motivo LIKE 'Repetir DG%%'", (aid,))
    assert repetir == [(True,)] * 3
    assert _todas("SELECT id FROM trabalho_diario WHERE animal_id = %s AND concluida = FALSE", (aid,)) == []


def test_dg_cedo_demais_nao_grava_o_registo(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    _inseminada_ha(aid, 5)
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Positivo"))
    assert r.json()["detail"]["code"] == "web.registo.error.dg_too_early"
    assert _todas("SELECT id FROM registo_clinico WHERE animal_id = %s", (aid,)) == []


def test_apagar_registo_deixa_rasto(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    rid = c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 2})).json()["id"]
    assert c.delete(f"/api/animais/{aid}/registos/{rid}").status_code == 200
    rasto = _todas("SELECT dados_antigos->'dados', dados_novos FROM historico_edicoes WHERE tabela_nome = 'registo_clinico' AND record_id = %s", (rid,))
    assert rasto == [({"CER": {"grau": 2}}, {"acao": "apagado"})]
    _exec("DELETE FROM historico_edicoes WHERE tabela_nome = 'registo_clinico' AND record_id = %s", (rid,))


def test_registo_com_dg_nao_muda_o_dg_nem_apaga_resultado(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    op = _inseminada_ha(aid, 14)
    corpo = _registo(DG="Positivo", CER={"grau": 1})
    rid = c.post(f"/api/animais/{aid}/registos", json=corpo).json()["id"]
    # Corrigir o resto do registo pode; mudar o DG não.
    assert c.put(f"/api/animais/{aid}/registos/{rid}", json={**corpo, "dados": {"DG": "Positivo", "CER": {"grau": 2}}}).status_code == 200
    r = c.put(f"/api/animais/{aid}/registos/{rid}", json={**corpo, "dados": {"DG": "Negativo"}})
    assert r.json()["detail"]["code"] == "web.registo.error.dg_locked"
    r = c.delete(f"/api/animais/{aid}/registos/{rid}")
    assert r.json()["detail"]["code"] == "web.registo.error.dg_locked_delete"
    assert _exec("SELECT resultado FROM inseminacoes WHERE operation_id = %s::uuid", (op,))[0] == "gestacao_confirmada"


def test_apagar_registo_com_dg_inconclusivo_leva_o_dg(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    _inseminada_ha(aid, 14)
    rid = c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Inconclusivo")).json()["id"]
    assert c.delete(f"/api/animais/{aid}/registos/{rid}").status_code == 200
    assert _todas("SELECT id FROM diagnosticos_gestacao WHERE animal_id = %s", (aid,)) == []


def test_pg_em_egua_gestante_ou_inseminada_pede_confirmacao(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    op = _inseminada_ha(aid, 5)
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(TX={"pg": 1}))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "web.registo.confirm_pg_inseminated"
    _exec("UPDATE inseminacoes SET resultado = 'gestacao_confirmada' WHERE operation_id = %s::uuid", (op,))
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(TX={"pg": 1}))
    assert r.json()["detail"]["code"] == "web.registo.confirm_pg_pregnant"
    assert _todas("SELECT id FROM registo_clinico WHERE animal_id = %s", (aid,)) == []
    # Confirmado no ecrã: grava.
    assert c.post(f"/api/animais/{aid}/registos", json={**_registo(TX={"pg": 1}), "confirmar_pg": True}).status_code == 201


def test_pg_sem_inseminacao_nao_pergunta(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(TX={"pg": 1})).status_code == 201


def test_dg_repetido_no_mesmo_dia_avisa(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    _inseminada_ha(aid, 14)
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Inconclusivo")).json()["dg_mesmo_dia"] is False
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Positivo")).json()["dg_mesmo_dia"] is True


def test_proxima_consulta_marcar_mudar_e_terminar(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    assert c.get(f"/api/animais/{aid}/proxima-consulta").json()["falta"] is False
    # Gravar uma consulta: falta marcar a próxima (aparece no Trabalho diário).
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 2})).status_code == 201
    e = c.get(f"/api/animais/{aid}/proxima-consulta").json()
    assert e["falta"] is True and e["marcada"] is None and e["pode_terminar"] is True
    assert aid in [x["animal_id"] for x in c.get("/api/trabalho").json()["sem_proxima"]]

    # Hoje não serve (é a consulta que se acabou de fazer).
    hoje = date.today()
    r = c.put(f"/api/animais/{aid}/proxima-consulta", json={"data": hoje.isoformat()})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "web.next_visit.error.future"
    r = c.put(f"/api/animais/{aid}/proxima-consulta", json={"data": (hoje + timedelta(days=3)).isoformat(), "observacoes": " ver OE "})
    assert r.status_code == 200, r.text
    e = c.get(f"/api/animais/{aid}/proxima-consulta").json()
    assert e["falta"] is False and e["marcada"]["data"] == (hoje + timedelta(days=3)).isoformat() and e["marcada"]["observacoes"] == "ver OE"
    assert aid not in [x["animal_id"] for x in c.get("/api/trabalho").json()["sem_proxima"]]

    # Só uma marcada: marcar de novo muda a data.
    c.put(f"/api/animais/{aid}/proxima-consulta", json={"data": (hoje + timedelta(days=5)).isoformat()})
    marcadas = _todas(
        "SELECT data_tarefa, motivo FROM trabalho_diario WHERE animal_id = %s AND tipo = 'observacao_clinica' AND concluida = FALSE", (aid,)
    )
    assert marcadas == [(hoje + timedelta(days=5), "Próxima consulta")]

    # Terminar: tem de se escrever TERMINAR; fecha só as consultas.
    _exec(
        """INSERT INTO trabalho_diario (animal_id, data_tarefa, tipo, motivo, urgencia)
           VALUES (%s, CURRENT_DATE + 9, 'diagnostico_gestacao', 'teste', 'observacao')""",
        (aid,),
    )
    r = c.post(f"/api/animais/{aid}/terminar-consultas", json={"confirmacao": "sim"})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "web.next_visit.error.word"
    r = c.post(f"/api/animais/{aid}/terminar-consultas", json={"confirmacao": " terminar "})
    assert r.status_code == 200 and r.json()["fechadas"] == 1  # a marcada (a de hoje fechou-a o registo)
    e = c.get(f"/api/animais/{aid}/proxima-consulta").json()
    assert e["terminadas"] is True and e["falta"] is False and e["marcada"] is None
    assert [o["tipo"] for o in e["outras"]] == ["diagnostico_gestacao"]

    # Um exame novo recomeça o ciclo.
    c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 1}))
    e = c.get(f"/api/animais/{aid}/proxima-consulta").json()
    assert e["terminadas"] is False and e["falta"] is True



def test_inducao_marcada_feita_no_dia(ctx):
    # Marcada ontem para hoje às 20h; hoje grava-se a indução feita (agora):
    # fecha o "Induzir" e o "Inseminar" passa para 24 h depois desta, sem duplicar.
    c, aid = ctx["c"], ctx["animal"]()
    marcada = (datetime.now() + timedelta(hours=3)).replace(second=0, microsecond=0)
    c.post(f"/api/animais/{aid}/registos", json=_registo(TX={"inducao": {"data": marcada.isoformat(), "produto": "hCG"}}))
    assert _todas("SELECT tipo FROM trabalho_diario WHERE animal_id = %s AND NOT concluida AND tipo IN ('induzir', 'inseminar') ORDER BY tipo", (aid,)) == [
        ("induzir",), ("inseminar",)]
    feita = datetime.now().replace(second=0, microsecond=0)
    c.post(f"/api/animais/{aid}/registos", json=_registo(TX={"inducao": {"data": feita.isoformat(), "produto": "hCG"}}))
    assert _todas("SELECT tipo, concluida FROM trabalho_diario WHERE animal_id = %s AND tipo = 'induzir'", (aid,)) == [("induzir", True)]
    ins = _todas("SELECT data_tarefa FROM trabalho_diario WHERE animal_id = %s AND tipo = 'inseminar' AND NOT concluida", (aid,))
    assert ins == [((feita + timedelta(hours=24)).date(),)]


def test_edema_vai_ate_4_cruzes(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(UT={"edema": 4, "liquido": 0})).status_code == 201
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(UT={"edema": 5, "liquido": 0})).status_code == 422



def test_inseminacao_marcada_pode_ser_a_proxima_consulta(ctx):
    # A janela continua a abrir; mostra a inseminação marcada e deixa mudar-lhe o dia.
    c, aid = ctx["c"], ctx["animal"]()
    marcada = (datetime.now() + timedelta(days=1)).replace(hour=20, minute=0, second=0, microsecond=0)
    c.post(f"/api/animais/{aid}/registos", json=_registo(TX={"inducao": {"data": marcada.isoformat()}}))
    e = c.get(f"/api/animais/{aid}/proxima-consulta").json()
    assert e["falta"] is True and e["inseminar"]["data"] == (marcada + timedelta(hours=24)).date().isoformat()
    novo = (date.today() + timedelta(days=3)).isoformat()
    assert c.put(f"/api/animais/{aid}/proxima-consulta/inseminacao", json={"data": novo}).status_code == 200
    e = c.get(f"/api/animais/{aid}/proxima-consulta").json()
    assert e["falta"] is False and e["inseminar"]["data"] == novo and e["marcada"] is None


def test_inseminacoes_aparecem_no_diario(ctx):
    # A inseminação entra na cronologia do Diário clínico, entre os exames.
    c, aid = ctx["c"], ctx["animal"]()
    c.post(f"/api/animais/{aid}/registos", json=_registo(CER={"grau": 2}))
    r = c.post("/api/inseminacoes", json={
        "animal_id_egua": aid, "garanhao": f"{P}Zeus", "data_inseminacao": date.today().isoformat(), "hora_inseminacao": "23:59",
        "linhas": [], "fresco": True,
    })
    assert r.status_code == 201, r.text
    h = c.get(f"/api/animais/{aid}/registos").json()["historico"]
    assert h[0]["inseminacao"]["fresco"] is True and h[0]["inseminacao"]["garanhao"] == f"{P}Zeus"
    assert h[1]["dados"]["CER"]["grau"] == 2


def test_depois_da_ovulacao_diagnostico_transferencia_ou_sem_efeito(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    hoje = date.today()
    tarefas = lambda tipo: _todas(  # noqa: E731
        "SELECT data_tarefa, motivo FROM trabalho_diario WHERE animal_id = %s AND tipo = %s AND NOT concluida ORDER BY id",
        (aid, tipo),
    )
    falta = lambda: c.get(f"/api/animais/{aid}/proxima-consulta").json()["falta"]  # noqa: E731
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(OE={"foliculos": [{"tamanho": None, "achados": ["OV"]}]})).status_code == 201
    assert falta() is True
    url = f"/api/animais/{aid}/apos-ovulacao"

    # Diagnóstico: o dia tem de ser depois de hoje; esse dia é a próxima consulta.
    assert c.post(url, json={"decisao": "diagnostico"}).status_code == 422
    assert c.post(url, json={"decisao": "diagnostico", "data": hoje.isoformat()}).status_code == 422
    assert c.post(url, json={"decisao": "diagnostico", "data": (hoje + timedelta(days=14)).isoformat()}).status_code == 200
    assert falta() is False
    # Escolher de novo muda o dia (não fica outro).
    assert c.post(url, json={"decisao": "diagnostico", "data": (hoje + timedelta(days=15)).isoformat()}).status_code == 200
    assert [d for d, _ in tarefas("diagnostico_gestacao")] == [hoje + timedelta(days=15)]

    # Transferência de embrião no dia escolhido.
    assert c.post(url, json={"decisao": "transferencia", "data": (hoje + timedelta(days=8)).isoformat()}).status_code == 200
    assert [d for d, _ in tarefas("transferencia_embriao")] == [hoje + timedelta(days=8)]

    # Sem efeito: PG daqui a 5 dias (tratamento, a amarelo no Trabalho diário).
    assert c.post(url, json={"decisao": "sem_efeito"}).status_code == 200
    (dia, motivo), = tarefas("tratamento")
    assert dia == hoje + timedelta(days=5) and motivo.startswith("Tratamento: PG")


def test_verificar_ovulacao_repete_ate_haver_ovulacao(ctx):
    c, aid = ctx["c"], ctx["animal"](tarefa="verificar_ovulacao")
    amanha = date.today() + timedelta(days=1)
    abertas = lambda: _todas(  # noqa: E731
        "SELECT data_tarefa FROM trabalho_diario WHERE animal_id = %s AND tipo = 'verificar_ovulacao' AND NOT concluida",
        (aid,),
    )
    # Ovários vistos mas sem OV: fecha a de hoje e volta amanhã (só uma).
    sem_ov = _registo(OD={"foliculos": [{"tamanho": 35, "achados": []}]})
    r = c.post(f"/api/animais/{aid}/registos", json=sem_ov)
    assert r.status_code == 201 and r.json()["tarefas_criadas"] == 1
    assert abertas() == [(amanha,)]
    # Com OV: já não volta (a de amanhã fica, a ovulação decide o resto).
    _exec("UPDATE trabalho_diario SET data_tarefa = CURRENT_DATE WHERE animal_id = %s AND tipo = 'verificar_ovulacao' AND NOT concluida", (aid,))
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(OE={"foliculos": [{"achados": ["OV"]}]}))
    assert r.status_code == 201 and abertas() == []
    # Terminar as consultas também pára o "Verificar ovulação".
    _exec(
        """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo)
           SELECT %s, id, %s, 'verificar_ovulacao', 'x' FROM estadias WHERE animal_id = %s""",
        (aid, amanha, aid),
    )
    assert c.post(f"/api/animais/{aid}/terminar-consultas", json={"confirmacao": "TERMINAR"}).status_code == 200
    assert abertas() == []


def test_vista_hoje_e_marcada_outra_a_de_amanha_desaparece(ctx):
    # Estava para amanhã (1.ª observação) e havia outra em atraso: vê-se hoje,
    # marca-se a próxima para daqui a 5 dias — a de amanhã já não aparece.
    c, aid = ctx["c"], ctx["animal"]()
    eid = _todas("SELECT id FROM estadias WHERE animal_id = %s", (aid,))[0][0]
    _exec("UPDATE trabalho_diario SET data_tarefa = CURRENT_DATE - 3 WHERE animal_id = %s", (aid,))  # em atraso
    for dias, tipo in ((1, "primeira_observacao"), (3, "observacao_clinica"), (2, "tratamento"), (1, "verificar_ovulacao")):
        _exec(
            """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo, urgencia)
               VALUES (%s, %s, CURRENT_DATE + %s, %s, 'teste', 'observacao')""",
            (aid, eid, dias, tipo),
        )
    # Com OV hoje, o "Verificar ovulação" de amanhã também deixa de ser preciso.
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(OE={"foliculos": [{"achados": ["OV"]}]})).status_code == 201
    por_fazer = lambda: _todas(  # noqa: E731
        "SELECT tipo, data_tarefa - CURRENT_DATE FROM trabalho_diario WHERE animal_id = %s AND NOT concluida ORDER BY data_tarefa, tipo", (aid,)
    )
    # A em atraso e a de amanhã fecham-se com o registo de hoje.
    assert por_fazer() == [("tratamento", 2), ("observacao_clinica", 3)]
    assert c.put(f"/api/animais/{aid}/proxima-consulta", json={"data": (date.today() + timedelta(days=5)).isoformat()}).status_code == 200
    # Fica só a nova consulta (a de daqui a 3 dias passou para o dia escolhido); o tratamento fica.
    assert por_fazer() == [("tratamento", 2), ("observacao_clinica", 5)]
    # Marcar para amanhã: fica a de amanhã.
    _exec(
        """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo, urgencia)
           VALUES (%s, %s, CURRENT_DATE + 1, 'primeira_observacao', 'teste', 'observacao')""",
        (aid, eid),
    )
    assert c.put(f"/api/animais/{aid}/proxima-consulta", json={"data": (date.today() + timedelta(days=1)).isoformat()}).status_code == 200
    assert por_fazer() == [("observacao_clinica", 1), ("primeira_observacao", 1), ("tratamento", 2)]


def test_tratamento_sistemico_com_o_que_se_usa(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    nome = f"{P}Penicilina IM"
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(TX={"sistemico": f"  {nome}  ", "marcar": {"dias": "1"}}))
    assert r.status_code == 201, r.text
    g = c.get(f"/api/animais/{aid}/registos").json()
    assert g["historico"][0]["dados"]["TX"]["sistemico"] == nome
    # Fica na lista para a próxima vez, e a próxima toma diz o que é.
    assert nome in g["sistemicos"]
    motivo = _todas("SELECT motivo FROM trabalho_diario WHERE animal_id = %s AND tipo = 'tratamento' AND NOT concluida", (aid,))[0][0]
    assert motivo == f"Tratamento: Sistémico {nome}"


def test_receptora_inducao_pede_verificar_ovulacao_e_dia_do_ciclo(ctx):
    c, aid = ctx["c"], ctx["animal"](tipo="receptora")
    agora = datetime.now().replace(second=0, microsecond=0)
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(TX={"inducao": {"data": agora.isoformat(), "produto": "hCG"}})).status_code == 201
    # Na receptora não se insemina: 48 h depois, "Verificar ovulação".
    tarefas = _todas("SELECT tipo, data_tarefa FROM trabalho_diario WHERE animal_id = %s AND NOT concluida AND tipo IN ('inseminar', 'verificar_ovulacao')", (aid,))
    assert tarefas == [("verificar_ovulacao", (agora + timedelta(hours=48)).date())]

    # OV = D0. Dia do ciclo nas Éguas e na próxima consulta; TE de D4 a D9.
    _exec("UPDATE trabalho_diario SET data_tarefa = CURRENT_DATE WHERE animal_id = %s AND tipo = 'verificar_ovulacao'", (aid,))
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(OD={"foliculos": [{"achados": ["OV"]}]})).status_code == 201
    ciclo = lambda: {x["id"]: x for x in c.get("/api/animais/eguas").json()}[aid]["ciclo"]  # noqa: E731
    assert ciclo()["dia"] == 0 and ciclo()["janela_te"] is False
    _exec("UPDATE registo_clinico SET data_registo = data_registo - INTERVAL '5 days' WHERE animal_id = %s", (aid,))
    assert ciclo()["dia"] == 5 and ciclo()["janela_te"] is True and ciclo()["sugerir_pg"] is False
    # D11 sem embrião: sugere-se PG (no Trabalho diário e na próxima consulta) — não se marca sozinha.
    _exec("UPDATE registo_clinico SET data_registo = data_registo - INTERVAL '6 days' WHERE animal_id = %s", (aid,))
    assert c.get(f"/api/animais/{aid}/proxima-consulta").json()["receptora"]["sugerir_pg"] is True
    assert aid in [x["animal_id"] for x in c.get("/api/trabalho").json()["receptoras_pg"]]
    assert not _todas("SELECT 1 FROM trabalho_diario WHERE animal_id = %s AND tipo = 'tratamento'", (aid,))


def test_lavagem_com_produtos_e_sem_vezes(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    outro = f"{P}Soro"
    tx = {"lavagem": 1, "lavagem_produtos": ["Betadine", "DMSO"], "lavagem_outro": outro, "pg": 1, "ocitocina": {"vezes": 1, "hora": "8h"},
          "marcar": {"dias": "1"}}
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(TX=tx)).status_code == 201
    g = c.get(f"/api/animais/{aid}/registos").json()
    assert outro in g["lavagens"] and {"Betadine", "Vinagre", "DMSO"} <= set(g["lavagens"])
    motivo = _todas("SELECT motivo FROM trabalho_diario WHERE animal_id = %s AND tipo = 'tratamento' AND NOT concluida", (aid,))[0][0]
    assert motivo == f"Tratamento: Ocitocina 8h · PG · Lavagem Betadine + DMSO + {outro}"


def test_dg_positivo_sem_ovarios_e_a_confirmacao_serve_de_proxima_consulta(ctx):
    c, aid = ctx["c"], ctx["animal"](tarefa="verificar_ovulacao")
    _inseminada_ha(aid, 14)
    _exec(
        """INSERT INTO trabalho_diario (animal_id, estadia_id, data_tarefa, tipo, motivo)
           SELECT %s, id, CURRENT_DATE, 'diagnostico_gestacao', 'DG' FROM estadias WHERE animal_id = %s""",
        (aid, aid),
    )
    abertas = lambda tipo: _todas(  # noqa: E731
        "SELECT data_tarefa FROM trabalho_diario WHERE animal_id = %s AND tipo = %s AND NOT concluida", (aid, tipo)
    )
    # Positivo: grava sem os ovários e já não volta o "Verificar ovulação".
    r = c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Positivo"))
    assert r.status_code == 201 and abertas("verificar_ovulacao") == []
    assert abertas("confirmacao_gestacao") == [(date.today() + timedelta(days=14),)]
    # A confirmação marcada pelo sistema serve de próxima consulta: muda-se o
    # dia e confirma-se, sem marcar outra consulta por cima.
    e = c.get(f"/api/animais/{aid}/proxima-consulta").json()
    assert e["falta"] is True
    conf = next(o for o in e["outras"] if o["tipo"] == "confirmacao_gestacao")
    dia = date.today() + timedelta(days=16)
    r = c.put(f"/api/animais/{aid}/proxima-consulta/automaticas", json={"tarefas": [{"id": conf["id"], "data": dia.isoformat()}]})
    assert r.status_code == 200
    assert abertas("confirmacao_gestacao") == [(dia,)] and abertas("observacao_clinica") == []
    assert c.get(f"/api/animais/{aid}/proxima-consulta").json()["falta"] is False


def test_dg_inconclusivo_repetir_no_dia_escolhido(ctx):
    c, aid = ctx["c"], ctx["animal"]()
    _inseminada_ha(aid, 14)
    assert c.post(f"/api/animais/{aid}/registos", json=_registo(DG="Inconclusivo")).status_code == 201
    repetir = "SELECT data_tarefa FROM trabalho_diario WHERE animal_id = %s AND motivo LIKE 'Repetir DG%%' AND NOT concluida"
    assert _todas(repetir, (aid,)) == [(date.today() + timedelta(days=2),)]
    tid = c.get(f"/api/animais/{aid}/proxima-consulta").json()["outras"][0]["id"]
    dia = date.today() + timedelta(days=3)
    assert c.put(f"/api/animais/{aid}/proxima-consulta/automaticas", json={"tarefas": [{"id": tid, "data": dia.isoformat()}]}).status_code == 200
    assert _todas(repetir, (aid,)) == [(dia,)]
    # Sem nada marcado não se pode "confirmar": é preciso marcar a consulta.
    _exec("UPDATE trabalho_diario SET concluida = TRUE WHERE animal_id = %s", (aid,))
    r = c.put(f"/api/animais/{aid}/proxima-consulta/automaticas", json={"tarefas": []})
    assert r.json()["detail"]["code"] == "web.next_visit.error.nothing_scheduled"
    # Nem mudar para o passado.
    r = c.put(f"/api/animais/{aid}/proxima-consulta/automaticas", json={"tarefas": [{"id": tid, "data": "2020-01-01"}]})
    assert r.status_code == 422


def test_tratamento_marcado_nao_serve_de_proxima_consulta(ctx):
    c, aid = ctx["c"], ctx["animal"](tarefa="tratamento")
    r = c.put(f"/api/animais/{aid}/proxima-consulta/automaticas", json={"tarefas": []})
    assert r.json()["detail"]["code"] == "web.next_visit.error.nothing_scheduled"
