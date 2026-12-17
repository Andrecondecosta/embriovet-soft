// Trabalho offline: estado da rede, fila das gravações feitas sem rede (envio
// automático quando a rede volta) e o pacote com os dados do campo.
//
// O servidor não grava duas vezes o mesmo pedido (X-Pedido) e usa o dia em
// que foi feito (X-Feito-Em) — backend/offline.py.

import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { guardarMeta, guardarNaFila, guardarRespostas, lerMeta, lerResposta, listarFila, tirarDaFila, type ItemFila } from "./db";

export type { ItemFila } from "./db";

interface Estado {
  online: boolean;
  fila: ItemFila[];
  aEnviar: boolean;
  /** Quando chegou o último pacote (dados do campo no aparelho). */
  pacoteEm: number | null;
  /** A sessão expirou: entrar de novo para enviar. */
  precisaLogin: boolean;
}

let estado: Estado = {
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  fila: [],
  aEnviar: false,
  pacoteEm: null,
  precisaLogin: false,
};
const ouvintes = new Set<() => void>();
const mudar = (x: Partial<Estado>) => {
  estado = { ...estado, ...x };
  ouvintes.forEach((f) => f());
};

export const useOffline = () =>
  useSyncExternalStore(
    (f) => {
      ouvintes.add(f);
      return () => ouvintes.delete(f);
    },
    () => estado,
  );

export const semRede = () => estado.online && mudar({ online: false });
export const comRede = () => {
  if (!estado.online) {
    mudar({ online: true });
    void sincronizar();
  }
};

/** Dia de hoje no aparelho (AAAA-MM-DD). */
export const hojeLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const novoId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
        (Number(c) ^ (Math.floor(Math.random() * 256) & (15 >> (Number(c) / 4)))).toString(16),
      );

// Gravações que precisam de rede (não ficam na fila): faturação, definições,
// importar, stock e contentores, proprietários, login.
const SO_COM_REDE = [/^\/auth\//, /^\/faturacao/, /^\/definicoes/, /^\/importar/, /^\/settings/, /^\/relatorios/, /^\/owners/, /^\/mapa/,
  /^\/stock/, /^\/transferencias/];
export const aceitaOffline = (caminho: string) => !SO_COM_REDE.some((r) => r.test(caminho));

// ── Rótulos (o que se vê na lista "por enviar") ─────────────────────────────

const ROTULOS: [RegExp, string, string?][] = [
  [/^\/animais\/(\d+)\/registos$/, "web.offline.what.consulta", "POST"],
  [/^\/animais\/(\d+)\/registos\/\d+$/, "web.offline.what.consulta_editar", "PUT"],
  [/^\/animais\/(\d+)\/registos\/\d+$/, "web.offline.what.consulta_apagar", "DELETE"],
  [/^\/animais\/(\d+)\/proxima-consulta$/, "web.offline.what.proxima"],
  [/^\/animais\/(\d+)\/proxima-consulta\/inseminacao$/, "web.offline.what.proxima"],
  [/^\/animais\/(\d+)\/terminar-consultas$/, "web.offline.what.terminar"],
  [/^\/animais\/(\d+)\/apos-ovulacao$/, "web.offline.what.ovulacao"],
  [/^\/animais\/(\d+)\/resultado$/, "web.offline.what.dg"],
  [/^\/animais\/(\d+)\/transferencia$/, "web.offline.what.te"],
  [/^\/animais\/(\d+)\/inovulacao$/, "web.offline.what.ino"],
  [/^\/trabalho\/\d+\/concluir$/, "web.offline.what.tarefa"],
  [/^\/trabalho\/\d+\/cancelar$/, "web.offline.what.tarefa_cancelar"],
  [/^\/inseminacoes$/, "web.offline.what.inseminacao"],
  [/^\/inseminacoes\/operacao\//, "web.offline.what.inseminacao_editar"],
  [/^\/embrioes\/receber$/, "web.offline.what.embrioes_receber"],
  [/^\/embrioes\/saida$/, "web.offline.what.embrioes_saida"],
  [/^\/estadias$/, "web.offline.what.entrada"],
  [/^\/estadias\/\d+\/saida$/, "web.offline.what.saida"],
  [/^\/estadias\/\d+\/localizacao$/, "web.offline.what.localizacao"],
  [/^\/voltas\//, "web.offline.what.volta"],
  [/^\/animais\/(\d+)/, "web.offline.what.ficha"],
];

async function rotular(metodo: string, caminho: string, corpo: unknown): Promise<{ rotulo: string; animal: string | null }> {
  const r = ROTULOS.find(([re, , m]) => re.test(caminho) && (!m || m === metodo));
  const id = r?.[0].exec(caminho)?.[1] ?? (corpo as { animal_id_egua?: number } | undefined)?.animal_id_egua;
  const ficha = id ? ((await lerResposta(`/animais/${id}`))?.dados as { nome?: string } | undefined) : undefined;
  return { rotulo: r?.[1] ?? "web.offline.what.outro", animal: ficha?.nome ?? null };
}

// ── Fila ────────────────────────────────────────────────────────────────────

let utilizador: string | null = null;
let queryClient: QueryClient | null = null;

/** Quem tem a sessão aberta (cada um só envia o que fez). */
export const definirUtilizador = (u: string | null) => {
  utilizador = u;
  if (u) mudar({ precisaLogin: false });
};

let aoPorNaFila: (() => void) | null = null;
/** Avisar (no ecrã) que uma gravação ficou no aparelho para enviar. */
export const definirAvisoFila = (f: () => void) => {
  aoPorNaFila = f;
};

export async function porNaFila(x: Pick<ItemFila, "id" | "metodo" | "caminho" | "corpo" | "feitoEm">) {
  const { rotulo, animal } = await rotular(x.metodo, x.caminho, x.corpo);
  await guardarNaFila({ ...x, criadoEm: Date.now(), utilizador, rotulo, animal, erro: null });
  await recarregarFila();
  aoPorNaFila?.();
}

async function recarregarFila() {
  mudar({ fila: await listarFila() });
}

/** Erros que se resolvem a confirmar (o ecrã perguntaria): reenvia com a confirmação. */
const CONFIRMACOES: [RegExp, string][] = [
  [/^web\.registo\.confirm_pg_/, "confirmar_pg"],
  [/^web\.insem\.error\.mare_pregnant$/, "confirmar_gestante"],
  [/^web\.stays\.confirm_exit$/, "confirmar"],
];
export const campoConfirmar = (code: string) => CONFIRMACOES.find(([re]) => re.test(code))?.[1] ?? null;

// Repetição de algo que já ficou gravado: conta como enviado.
const JA_GRAVADO = new Set(["web.insem.error.duplicate_submit"]);

async function lerErro(res: Response) {
  let detail: unknown = null;
  try {
    detail = (await res.json()).detail;
  } catch {
    // sem JSON
  }
  if (typeof detail === "string") return { status: res.status, code: detail, params: {} };
  if (detail && typeof detail === "object" && "code" in detail) {
    const d = detail as { code: string; params?: Record<string, string | number> };
    return { status: res.status, code: d.code, params: d.params ?? {} };
  }
  return { status: res.status, code: "web.error.generic", params: {} };
}

let aEnviar: Promise<void> | null = null;

/** Envia a fila por ordem. Pára sem rede (tenta mais tarde); um erro de
 *  validação fica marcado no item para se resolver à mão. */
export function enviarFila(): Promise<void> {
  aEnviar ??= (async () => {
    mudar({ aEnviar: true });
    let enviados = 0;
    try {
      for (const item of await listarFila()) {
        if (item.erro || (item.utilizador && utilizador && item.utilizador !== utilizador)) continue;
        let res: Response;
        try {
          res = await fetch(`/api${item.caminho}`, {
            method: item.metodo,
            credentials: "same-origin",
            headers: {
              "X-Pedido": item.id,
              "X-Feito-Em": item.feitoEm,
              ...(item.corpo !== undefined ? { "Content-Type": "application/json" } : {}),
            },
            body: item.corpo !== undefined ? JSON.stringify(item.corpo) : undefined,
          });
        } catch {
          semRede();
          break;
        }
        comRedeSemSincronizar();
        if (res.ok) {
          await tirarDaFila(item.id);
          enviados++;
          continue;
        }
        const erro = await lerErro(res);
        if (JA_GRAVADO.has(erro.code)) {
          await tirarDaFila(item.id);
          enviados++;
          continue;
        }
        if (res.status === 401) {
          mudar({ precisaLogin: true });
          break;
        }
        // Servidor em baixo ou o mesmo envio ainda a ser tratado: mais tarde.
        if (res.status >= 500 || erro.code === "web.offline.in_progress") break;
        await guardarNaFila({ ...item, erro });
      }
    } finally {
      await recarregarFila();
      mudar({ aEnviar: false });
      aEnviar = null;
      if (enviados) {
        void queryClient?.invalidateQueries();
        void atualizarPacote(true);
      }
    }
  })();
  return aEnviar;
}

const comRedeSemSincronizar = () => estado.online || mudar({ online: true });

/** Reenviar um item com erro: com a confirmação pedida, se for o caso
 *  (id novo — o servidor guardou a resposta do anterior). */
export async function reenviar(item: ItemFila) {
  const campo = item.erro ? campoConfirmar(item.erro.code) : null;
  const corpo = campo && item.corpo && typeof item.corpo === "object" ? { ...(item.corpo as object), [campo]: true } : item.corpo;
  await tirarDaFila(item.id);
  await guardarNaFila({ ...item, id: novoId(), corpo, erro: null });
  await recarregarFila();
  await enviarFila();
}

export async function apagarDaFila(id: string) {
  await tirarDaFila(id);
  await recarregarFila();
}

// ── Pacote (dados do campo no aparelho) ─────────────────────────────────────

// O pacote renova-se de tantos em tantos minutos com rede (e logo depois de enviar).
const RENOVAR_PACOTE_MIN = 15;

let aBaixar: Promise<void> | null = null;

export function atualizarPacote(forcar = false): Promise<void> {
  if (!forcar && estado.pacoteEm && Date.now() - estado.pacoteEm < RENOVAR_PACOTE_MIN * 60_000) return Promise.resolve();
  aBaixar ??= (async () => {
    try {
      const res = await fetch("/api/offline/pacote", { credentials: "same-origin" });
      if (!res.ok) return;
      const p = (await res.json()) as { respostas: Record<string, unknown> };
      await guardarRespostas(p.respostas);
      const em = Date.now();
      await guardarMeta("pacote_em", em);
      mudar({ pacoteEm: em });
      comRedeSemSincronizar();
    } catch {
      semRede();
    } finally {
      aBaixar = null;
    }
  })();
  return aBaixar;
}

export async function sincronizar() {
  await enviarFila();
  await atualizarPacote();
}

let iniciado = false;

/** Arranque: fila guardada, envio e pacote quando há rede, e de tempos a tempos. */
export async function iniciarOffline(qc: QueryClient) {
  queryClient = qc;
  if (iniciado) return;
  iniciado = true;
  // Pede ao aparelho para não apagar os dados guardados (iPhone/iPad).
  void navigator.storage?.persist?.();
  mudar({ pacoteEm: (await lerMeta<number>("pacote_em")) ?? null });
  await recarregarFila();
  window.addEventListener("online", () => {
    mudar({ online: true });
    void sincronizar();
  });
  window.addEventListener("offline", () => mudar({ online: false }));
  // A app voltou a ficar à frente (iPhone: só envia com a app aberta).
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void sincronizar());
  setInterval(() => {
    if (estado.fila.some((i) => !i.erro)) void enviarFila();
    void atualizarPacote();
  }, 60_000);
  void sincronizar();
}
