"""Módulo de acesso à base de dados — pool de conexões PostgreSQL.

Centraliza a criação do pool, o context manager `get_connection()` e
helpers de conversão de tipos (numpy/pandas → Python nativo) usados
em todo o codebase.
"""

import os
import logging
import time
import datetime as dt
from contextlib import contextmanager
from contextvars import ContextVar
from urllib.parse import urlparse, parse_qs, urlencode, urlunparse

import numpy as np
import pandas as pd
import psycopg2
import psycopg2.pool
import streamlit as st

logger = logging.getLogger(__name__)


def to_py(v):
    """Converte tipos numpy/pandas para tipos Python aceites pelo psycopg2."""
    if v is None:
        return None

    try:
        if pd.isna(v):
            return None
    except Exception:
        pass

    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating,)):
        return float(v)
    if isinstance(v, (np.bool_,)):
        return bool(v)

    if isinstance(v, (pd.Timestamp,)):
        return v.to_pydatetime()

    if isinstance(v, (dt.date, dt.datetime)):
        return v

    return v


def ensure_sslmode_require(url: str) -> str:
    """Garante que o URL contém sslmode=require (obrigatório p/ Render PG)."""
    if not url:
        return url
    parsed = urlparse(url)
    qs = parse_qs(parsed.query)
    if "sslmode" not in qs:
        qs["sslmode"] = ["require"]
        parsed = parsed._replace(query=urlencode(qs, doseq=True))
    return urlunparse(parsed)


def is_production_database_url(url: str) -> bool:
    """True se `url` apontar para a base gerida pelo Render (produção) —
    identificado pelo host, não por qual variável de ambiente o trouxe.
    Usado para mostrar um aviso visível caso a app alguma vez fique
    ligada à produção sem ser o próprio deployment no Render (ver
    `app.py`, onde localmente `DATABASE_URL` é sempre substituída por
    `TEST_DATABASE_URL` — isto é só uma rede de segurança adicional)."""
    if not url:
        return False
    return "render.com" in (urlparse(url).hostname or "")


# TCP keepalives: o servidor/rede deixa de fechar tão facilmente ligações
# paradas no pool (e quando fecha, `_ligacao_valida` substitui-as).
# No psycopg2, `minconn` é também o nº máximo de ligações PARADAS que o
# pool guarda: com 1, qualquer ligação extra (outro utilizador ao mesmo
# tempo) era fechada ao ser devolvida e reaberta na vez seguinte — cada
# abertura ao Render custa várias idas e voltas (TLS + autenticação).
_POOL_MIN, _POOL_MAX = 3, 10
_KEEPALIVES = dict(keepalives=1, keepalives_idle=30, keepalives_interval=10, keepalives_count=5)


@st.cache_resource(show_spinner=False)
def build_connection_pool():
    """Constrói (uma única vez) o pool de conexões.

    `ThreadedConnectionPool` (com lock) e não `SimpleConnectionPool`: o
    Streamlit corre cada sessão na sua thread, e os `st.download_button`
    com callable (exportações, cópia de segurança) geram o ficheiro
    noutra — o pool é partilhado entre todas."""
    database_url = (os.getenv("DATABASE_URL") or "").strip()

    if database_url:
        database_url = ensure_sslmode_require(database_url)
        pool_obj = psycopg2.pool.ThreadedConnectionPool(
            _POOL_MIN, _POOL_MAX,
            dsn=database_url,
            **_KEEPALIVES,
        )
        logger.info("✅ Pool criado com DATABASE_URL (sslmode=require)")
        return pool_obj

    pool_obj = psycopg2.pool.ThreadedConnectionPool(
        _POOL_MIN, _POOL_MAX,
        dbname=os.getenv("DB_NAME", "embriovet"),
        user=os.getenv("DB_USER", "postgres"),
        password=os.getenv("DB_PASSWORD", "123"),
        host=os.getenv("DB_HOST", "localhost"),
        port=os.getenv("DB_PORT", "5432"),
        **_KEEPALIVES,
    )
    logger.info("✅ Pool criado localmente")
    return pool_obj


# Só se testa (SELECT 1) uma ligação que esteve parada mais do que isto:
# uma ligação usada há instantes está viva, e testar sempre duplicava as
# idas à BD em cada página.
_TESTAR_SE_PARADA_HA_S = 30
_ultimo_uso: dict = {}  # id(conn) -> time.monotonic() da devolução ao pool


def _ligacao_valida(conn) -> bool:
    """True se a ligação ainda está viva. O pool não sabe quando o
    servidor fecha uma ligação parada (inactividade, reinício, rede):
    continuaria a entregá-la e o primeiro uso falhava."""
    if conn.closed:
        return False
    if time.monotonic() - _ultimo_uso.get(id(conn), 0) < _TESTAR_SE_PARADA_HA_S:
        return True
    try:
        if conn.info.transaction_status != psycopg2.extensions.TRANSACTION_STATUS_IDLE:
            conn.rollback()
        with conn.cursor() as cur:
            cur.execute("SELECT 1")
        conn.rollback()
        return True
    except psycopg2.Error:
        return False


def _obter_ligacao_valida(pool, tentativas: int = 3):
    """Ligação do pool, descartando (e substituindo) as que já morreram."""
    for _ in range(tentativas):
        conn = pool.getconn()
        if _ligacao_valida(conn):
            return conn
        logger.warning("Ligação à BD fechada pelo servidor — a abrir uma nova")
        pool.putconn(conn, close=True)
    return pool.getconn()


# ── Fuso horário da clínica (Definições) ────────────────────────────────
# "Hoje" (CURRENT_DATE, date.today()) e as horas gravadas automaticamente
# (NOW()) seguem o fuso escolhido — senão, com o servidor em UTC, entre a
# meia-noite e a 1 h (horário de verão em Portugal) a app julgava que ainda
# era o dia anterior. Lido no máximo de minuto a minuto.
FUSO_PADRAO = "Europe/Lisbon"
_FUSO = {"valor": None, "lido": 0.0}


def _aplicar_fuso_processo(fuso: str) -> None:
    if os.environ.get("TZ") != fuso:
        os.environ["TZ"] = fuso
        time.tzset()


def esquecer_fuso() -> None:
    """Depois de mudar o fuso nas Definições: volta a lê-lo já."""
    _FUSO["lido"] = 0.0


def _preparar_fuso(conn) -> None:
    if _FUSO["valor"] is None or time.monotonic() - _FUSO["lido"] > 60:
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT fuso_horario FROM app_settings ORDER BY id LIMIT 1")
                row = cur.fetchone()
            fuso = (row and row[0]) or FUSO_PADRAO
        except psycopg2.Error:  # coluna ainda por criar (migração por aplicar)
            fuso = FUSO_PADRAO
        conn.rollback()
        _FUSO.update(valor=fuso, lido=time.monotonic())
        _aplicar_fuso_processo(fuso)
    fuso = _FUSO["valor"]
    if conn.info.parameter_status("TimeZone") != fuso:
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('TimeZone', %s, false)", (fuso,))
        conn.commit()


# "Hoje" de um pedido: uma gravação feita offline e enviada mais tarde traz o
# dia em que foi feita (backend/offline.py). As regras que dependem de hoje
# usam `dia_de_hoje()` no Python e `equicore_hoje()` no SQL (migração 055).
HOJE: ContextVar[dt.date | None] = ContextVar("equicore_hoje", default=None)
_HOJE_LIGACAO: dict[int, str] = {}


def dia_de_hoje() -> dt.date:
    return HOJE.get() or dt.date.today()


def _preparar_hoje(conn) -> None:
    valor = HOJE.get().isoformat() if HOJE.get() else ""
    if _HOJE_LIGACAO.get(id(conn)) == valor:
        return
    with conn.cursor() as cur:
        cur.execute("SELECT set_config('equicore.hoje', %s, false)", (valor,))
    conn.commit()
    _HOJE_LIGACAO[id(conn)] = valor


@contextmanager
def get_connection():
    """Context manager para gestão segura de conexões."""
    pool = build_connection_pool()
    conn = None
    try:
        conn = _obter_ligacao_valida(pool)
        _preparar_fuso(conn)
        _preparar_hoje(conn)
        yield conn
    except Exception as e:
        # Se a ligação morreu a meio, o rollback também falha — não pode
        # esconder o erro original (antes aparecia só "connection already
        # closed", sem dizer o que tinha falhado).
        if conn and not conn.closed:
            try:
                conn.rollback()
            except psycopg2.Error:
                pass
        logger.error(f"Erro na conexão: {e}")
        raise
    finally:
        if conn:
            if conn.closed:
                _ultimo_uso.pop(id(conn), None)
                _HOJE_LIGACAO.pop(id(conn), None)
            else:
                _ultimo_uso[id(conn)] = time.monotonic()
            pool.putconn(conn, close=bool(conn.closed))


def invalidate_data_cache():
    """Limpa o `st.cache_data` (todas as vistas com cache).

    Deve ser chamado após qualquer COMMIT que altere tabelas cujas
    leituras estejam decoradas com `@st.cache_data` — nomeadamente
    `estoque_dono`, `dono`, `contentores`, `transferencias`,
    `transferencias_externas` e `animais`.

    É seguro chamar fora de um contexto Streamlit (ex: testes pytest);
    nesses casos actua como no-op.
    """
    try:
        st.cache_data.clear()
    except Exception:
        # Fora de contexto Streamlit ou runtime não inicializado.
        pass
