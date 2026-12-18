"""Pacote para trabalhar offline: tudo o que os ecrãs do campo leem, de uma vez.

A app pede-o quando tem rede e guarda cada resposta no aparelho com o mesmo
endereço que o ecrã usa (ex.: "/animais/12/registos"); sem rede, o ecrã lê
dali. Inclui todas as éguas e receptoras ativas (ficha, diário clínico,
próxima consulta, reprodutivo, estadias), o Trabalho diário de hoje e dos
dias seguintes, as listas de escolha, o sémen para inseminar e os embriões.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any, Callable

from fastapi import APIRouter, Depends
from fastapi.encoders import jsonable_encoder

from backend.deps import get_current_user
from backend.routers import animais, consultas, dashboard, deslocacoes, embrioes, estadias, inseminacoes, opcoes, registo_clinico, trabalho

router = APIRouter(prefix="/api/offline", tags=["offline"])

# Trabalho diário: hoje e os dias seguintes (no campo vê-se o que vem aí).
DIAS_TRABALHO = 3


def _tentar(respostas: dict[str, Any], caminho: str, fn: Callable[[], Any]) -> None:
    """Uma resposta que falhe (ex.: animal sem acesso) não estraga o pacote."""
    try:
        respostas[caminho] = jsonable_encoder(fn())
    except Exception:  # noqa: BLE001 — fica só sem essa resposta
        pass


@router.get("/pacote")
def pacote(user: dict = Depends(get_current_user)):
    r: dict[str, Any] = {}
    hoje = date.today()
    for n in range(DIAS_TRABALHO):
        dia = hoje + timedelta(days=n)
        _tentar(r, f"/trabalho?dia={dia.isoformat()}", lambda dia=dia: trabalho.trabalho(dia, user))
    _tentar(r, "/dashboard", lambda: dashboard.dashboard(user))
    _tentar(r, "/animais/eguas", lambda: estadias.todas_as_eguas(user))
    _tentar(r, "/estadias/internadas", lambda: estadias.internadas(None, user))
    _tentar(r, "/estadias/opcoes", lambda: estadias.opcoes(user))
    for ativos in (False, True):
        sufixo = "?apenas_ativos=true" if ativos else ""
        _tentar(r, f"/opcoes/proprietarios{sufixo}", lambda ativos=ativos: opcoes.proprietarios(ativos, user))
        _tentar(r, f"/opcoes/contentores{sufixo}", lambda: opcoes.contentores(user))
        _tentar(r, f"/opcoes/garanhoes{sufixo}", lambda: opcoes.garanhoes(user))
    _tentar(r, "/opcoes/utilizadores", lambda: opcoes.utilizadores(user))
    _tentar(r, "/inseminacoes/lotes", lambda: inseminacoes.lotes(user))
    _tentar(r, "/inseminacoes/eguas", lambda: inseminacoes.eguas(user))
    _tentar(r, "/embrioes", lambda: embrioes.embrioes(False, user))
    _tentar(r, "/embrioes/movimentos", lambda: embrioes.movimentos(user))
    # A volta de hoje (km) e a localização da clínica.
    _tentar(r, "/voltas/hoje", lambda: deslocacoes.hoje(user))
    _tentar(r, "/voltas/clinica", lambda: deslocacoes.clinica(user))

    # Cada égua e receptora ativa: a ficha toda.
    eguas = r.get("/animais/eguas") or []
    for e in eguas:
        i = e["id"]
        _tentar(r, f"/animais/{i}", lambda i=i: animais.ficha(i, user))
        _tentar(r, f"/animais/{i}/registos", lambda i=i: registo_clinico.listar(i, False, user))
        _tentar(r, f"/animais/{i}/proxima-consulta", lambda i=i: consultas.estado(i, user))
        _tentar(r, f"/animais/{i}/reprodutivo", lambda i=i: animais.reprodutivo(i, user))
        _tentar(r, f"/animais/{i}/estadias", lambda i=i: animais.estadias(i, user))
    # Dadoras com transferência de embrião marcada: a página da transferência.
    tarefas = [
        t for k, v in r.items() if k.startswith("/trabalho?dia=") for t in [*v.get("por_fazer", []), *v.get("atrasadas", [])]
    ]
    for t in tarefas:
        if t.get("tipo") == "transferencia_embriao":
            i = t["animal_id"]
            _tentar(r, f"/animais/{i}/transferencia", lambda i=i: embrioes.pagina(i, user))
    return {"gerado_em": datetime.now().isoformat(timespec="seconds"), "respostas": r}
