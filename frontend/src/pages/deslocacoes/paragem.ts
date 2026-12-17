// Paragens das voltas (km): ao gravar algo numa égua externa, a app manda o
// ponto GPS do aparelho e a égua — o servidor junta a paragem à volta do dia
// (o cliente é o dono; éguas na clínica não contam). Sem rede vai para a fila.

import { api, definirAposGravar } from "../../api/client";
import { lerResposta } from "../../offline/db";

// Gravações numa égua que querem dizer "estive neste cliente".
const NA_EGUA = /^\/animais\/(\d+)\/(registos|apos-ovulacao|transferencia|inovulacao|resultado)$/;
const TAREFA = /^\/trabalho\/(\d+)\/concluir$/;

/** Ponto GPS do aparelho (ou nada: sem autorização, sem sinal). */
export const pontoGps = () =>
  new Promise<{ lat: number; lng: number } | null>((ok) => {
    if (!("geolocation" in navigator)) return ok(null);
    navigator.geolocation.getCurrentPosition(
      (p) => ok({ lat: Math.round(p.coords.latitude * 1e6) / 1e6, lng: Math.round(p.coords.longitude * 1e6) / 1e6 }),
      () => ok(null),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 15_000 },
    );
  });

async function depoisDeGravar(metodo: string, caminho: string, corpo: unknown) {
  if (metodo !== "POST") return;
  const m = NA_EGUA.exec(caminho);
  const tarefa = TAREFA.exec(caminho)?.[1];
  const animal = m?.[1] ?? (caminho === "/inseminacoes" ? (corpo as { animal_id_egua?: number })?.animal_id_egua : undefined);
  if (!animal && !tarefa) return;
  // Só éguas externas (na clínica não há deslocação): pela ficha guardada no aparelho.
  if (animal) {
    const ficha = (await lerResposta(`/animais/${animal}`))?.dados as { estadia_tipo?: string } | undefined;
    if (ficha && ficha.estadia_tipo !== "externo") return;
  }
  const gps = await pontoGps();
  await api("/voltas/paragem", "POST", {
    animal_id: animal ? Number(animal) : null,
    tarefa_id: tarefa ? Number(tarefa) : null,
    ...(gps ?? {}),
    em: new Date().toISOString(),
  }).catch(() => undefined);
}

export function ligarParagens() {
  definirAposGravar((metodo, caminho, corpo) => void depoisDeGravar(metodo, caminho, corpo));
}
