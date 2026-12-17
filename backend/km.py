"""Km das voltas: distância pela estrada e repartição pelos clientes.

Regra (combinada com a clínica): cada troço de estrada é pago pelos clientes
que precisaram dele. Ex.: cliente A a 5 km e B, C, D numa aldeia a 40 km —
os primeiros 5 km repartem-se pelos 4, os 35 seguintes pelos 3. A volta (ida
e volta) segue as mesmas partes; o que a volta tiver a mais (voltas dentro
da aldeia, ordem das visitas) reparte-se na mesma proporção.

Com o mapa (OpenRouteService), a estrada partilhada vê-se nas rotas da
clínica a cada cliente (troços iguais). Sem mapa (sem chave ou sem
resposta), é uma estimativa: linha reta × 1,3, e clientes na mesma direção
partilham o caminho até ao mais perto.
"""

from __future__ import annotations

import math
import os
from collections import defaultdict

import httpx

ORS_URL = "https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson"
MORADAS_URL = "https://api.heigit.org/pelias/v1/search"
FATOR_ESTIMATIVA = 1.3
# Clientes nesta abertura de direção (graus) contam como "o mesmo caminho" na estimativa.
MESMA_DIRECAO_GRAUS = 25

Ponto = tuple[float, float]  # (lat, lng)


def haversine_km(a: Ponto, b: Ponto) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371.0 * math.asin(math.sqrt(h))


def _rumo(a: Ponto, b: Ponto) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    y = math.sin(lo2 - lo1) * math.cos(la2)
    x = math.cos(la1) * math.sin(la2) - math.sin(la1) * math.cos(la2) * math.cos(lo2 - lo1)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def _angulo(a: float, b: float) -> float:
    """Diferença entre dois rumos (0–180°): 359° e 1° estão a 2°."""
    d = abs(a - b) % 360
    return min(d, 360 - d)


def rota(pontos: list[Ponto]) -> tuple[float, list[Ponto]] | None:
    """Km pela estrada e o desenho da rota (OpenRouteService); None sem chave/resposta."""
    chave = (os.getenv("ORS_API_KEY") or "").strip()
    if not chave or len(pontos) < 2:
        return None
    try:
        r = httpx.post(
            ORS_URL,
            headers={"Authorization": chave, "Content-Type": "application/json"},
            json={"coordinates": [[lng, lat] for lat, lng in pontos]},
            timeout=20,
        )
        r.raise_for_status()
        f = r.json()["features"][0]
        return f["properties"]["summary"]["distance"] / 1000, [(lat, lng) for lng, lat in f["geometry"]["coordinates"]]
    except Exception:  # noqa: BLE001 — sem mapa fica a estimativa
        return None


def procurar_morada(texto: str | None) -> Ponto | None:
    """Ponto de uma morada (para clientes sem ponto guardado); None se não se encontrar."""
    chave = (os.getenv("ORS_API_KEY") or "").strip()
    if not chave or not (texto or "").strip():
        return None
    try:
        r = httpx.get(
            MORADAS_URL,
            params={"text": texto, "boundary.country": "PT", "size": 1},
            headers={"Authorization": chave},
            timeout=15,
        )
        r.raise_for_status()
        lng, lat = r.json()["features"][0]["geometry"]["coordinates"]
        return lat, lng
    except Exception:  # noqa: BLE001 — fica sem ponto
        return None


def _partes_pelas_rotas(rotas: dict[int, list[Ponto]]) -> dict[int, float]:
    """Ida da clínica a cada cliente: cada troço da estrada repartido pelos
    clientes cuja rota passa nele."""
    def troco(a: Ponto, b: Ponto):
        return (round(a[0], 5), round(a[1], 5), round(b[0], 5), round(b[1], 5))

    usos: dict[tuple, set[int]] = defaultdict(set)
    for c, pts in rotas.items():
        for a, b in zip(pts, pts[1:]):
            usos[troco(a, b)].add(c)
    partes = {c: 0.0 for c in rotas}
    for c, pts in rotas.items():
        for a, b in zip(pts, pts[1:]):
            partes[c] += haversine_km(a, b) / len(usos[troco(a, b)])
    return partes


def _partes_estimadas(clinica: Ponto, clientes: dict[int, Ponto]) -> dict[int, float]:
    """Sem mapa: clientes na mesma direção partilham o caminho até ao mais
    perto (5 km pelos 4, os 35 seguintes pelos 3…)."""
    dist = {c: haversine_km(clinica, p) * FATOR_ESTIMATIVA for c, p in clientes.items()}
    rumo = {c: _rumo(clinica, p) for c, p in clientes.items()}
    grupos: list[list[int]] = []
    for c in sorted(clientes, key=lambda c: rumo[c]):
        g = next((g for g in grupos if min(_angulo(rumo[c], rumo[o]) for o in g) <= MESMA_DIRECAO_GRAUS), None)
        (g.append(c) if g is not None else grupos.append([c]))
    partes: dict[int, float] = {}
    for g in grupos:
        anterior, acumulado = 0.0, 0.0
        ordem = sorted(g, key=lambda c: dist[c])
        for i, c in enumerate(ordem):
            acumulado += (dist[c] - anterior) / (len(ordem) - i)
            anterior = dist[c]
            partes[c] = acumulado
    return partes


def calcular(clinica: Ponto, paragens: list[tuple[int, Ponto]]) -> dict:
    """Km da volta (clínica → paragens por ordem → clínica) e a parte de cada
    cliente: {"km", "estimado", "partes": {dono_id: km}}."""
    if not paragens:
        return {"km": 0.0, "estimado": False, "partes": {}}
    clientes: dict[int, Ponto] = {}
    for dono, p in paragens:
        clientes.setdefault(dono, p)
    volta = rota([clinica, *(p for _, p in paragens), clinica])
    rotas = {c: rota([clinica, p]) for c, p in clientes.items()} if volta else {}
    if volta and all(rotas.values()):
        total = volta[0]
        base = _partes_pelas_rotas({c: r[1] for c, r in rotas.items()})
        estimado = False
    else:
        pts = [clinica, *(p for _, p in paragens), clinica]
        total = sum(haversine_km(a, b) for a, b in zip(pts, pts[1:])) * FATOR_ESTIMATIVA
        base = _partes_estimadas(clinica, clientes)
        estimado = True
    soma = sum(base.values())
    if soma <= 0:
        partes = {c: total / len(clientes) for c in clientes}
    else:
        # Ida e volta pelas mesmas partes; o que a volta tiver a mais vai na mesma proporção.
        partes = {c: total * b / soma for c, b in base.items()}
    return {"km": round(total, 1), "estimado": estimado, "partes": {c: round(k, 1) for c, k in partes.items()}}
