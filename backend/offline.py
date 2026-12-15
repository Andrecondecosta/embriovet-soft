"""Trabalho offline: gravações feitas no campo sem rede e enviadas depois.

Cada gravação (POST/PUT/PATCH/DELETE) da app traz:
- `X-Pedido`: um id único. Se chegar duas vezes (o envio repetiu-se — a
  resposta perdeu-se, a rede caiu a meio), devolve-se a resposta guardada e
  não se grava de novo.
- `X-Feito-Em`: o dia em que foi feita no aparelho. As regras que dependem
  de "hoje" (tarefas de hoje, datas no futuro, dia da transferência…) usam
  esse dia — ver `modules.db.dia_de_hoje()` e `equicore_hoje()` no SQL.

Sem estes cabeçalhos tudo funciona como antes.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta

from fastapi import Request
from fastapi.responses import JSONResponse, Response

from modules.db import HOJE, get_connection

# Uma gravação feita offline há mais do que isto já não usa o dia dela
# (evita datas sem sentido de um relógio do aparelho errado).
DIAS_MAX_OFFLINE = 60
METODOS = {"POST", "PUT", "PATCH", "DELETE"}


def _feito_em(valor: str | None) -> date | None:
    try:
        dia = date.fromisoformat((valor or "").strip())
    except ValueError:
        return None
    hoje = date.today()
    return dia if hoje - timedelta(days=DIAS_MAX_OFFLINE) <= dia <= hoje else None


def _id(valor: str | None) -> str | None:
    try:
        return str(uuid.UUID((valor or "").strip()))
    except ValueError:
        return None


async def pedidos_offline(request: Request, call_next):
    if request.method not in METODOS or not request.url.path.startswith("/api/"):
        return await call_next(request)
    feito_em = _feito_em(request.headers.get("x-feito-em"))
    pedido = _id(request.headers.get("x-pedido"))
    token = HOJE.set(feito_em)
    try:
        if not pedido:
            return await call_next(request)
        with get_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """INSERT INTO pedidos_offline (id, metodo, caminho, feito_em) VALUES (%s, %s, %s, %s)
                       ON CONFLICT (id) DO NOTHING RETURNING id""",
                    (pedido, request.method, request.url.path[:500], feito_em),
                )
                novo = cur.fetchone() is not None
                if not novo:
                    cur.execute("SELECT estado, resposta FROM pedidos_offline WHERE id = %s", (pedido,))
                    estado, resposta = cur.fetchone()
            conn.commit()
        if not novo:
            if estado is None:
                # O mesmo envio ainda está a ser tratado: tenta-se mais tarde.
                return JSONResponse({"detail": {"code": "web.offline.in_progress", "params": {}}}, status_code=409)
            return Response(resposta or "", status_code=estado, media_type="application/json")

        r = await call_next(request)
        corpo = b"".join([parte async for parte in r.body_iterator])
        with get_connection() as conn:
            with conn.cursor() as cur:
                if r.status_code >= 500:
                    # Erro do servidor: pode voltar a tentar-se com o mesmo id.
                    cur.execute("DELETE FROM pedidos_offline WHERE id = %s", (pedido,))
                else:
                    cur.execute(
                        "UPDATE pedidos_offline SET estado = %s, resposta = %s WHERE id = %s",
                        (r.status_code, corpo.decode("utf-8", "replace"), pedido),
                    )
            conn.commit()
        return Response(corpo, status_code=r.status_code, headers={k: v for k, v in r.headers.items() if k.lower() != "content-length"},
                        media_type=r.media_type)
    finally:
        HOJE.reset(token)
