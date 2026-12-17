// Pequeno wrapper de fetch para a API. Os erros da API trazem uma chave de
// tradução (`detail` = "login.invalid") ou { code, params } — o ecrã traduz.
//
// Trabalho offline (src/offline): cada leitura fica guardada no aparelho e,
// sem rede, o ecrã lê a última; cada gravação leva um id único (X-Pedido) e o
// dia em que foi feita (X-Feito-Em) e, sem rede, fica na fila para enviar
// sozinha quando a rede voltar.

import { guardarResposta, lerResposta } from "../offline/db";
import { aceitaOffline, novoId, hojeLocal, porNaFila, semRede, comRede } from "../offline/fila";

export class ApiError extends Error {
  status: number;
  code: string;
  params: Record<string, string | number>;

  constructor(status: number, code: string, params: Record<string, string | number> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.params = params;
  }
}

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Resposta de uma gravação que ficou na fila do aparelho (sem rede). */
export interface Offline {
  offline: true;
  id: string;
}
export const ficouOffline = (r: unknown): r is Offline => !!r && typeof r === "object" && (r as Offline).offline === true;

let onUnauthorized: (() => void) | null = null;
// Depois de cada gravação (feita ou na fila): ex. a paragem da volta (km).
let aposGravar: ((metodo: string, caminho: string, corpo: unknown) => void) | null = null;
export const definirAposGravar = (fn: typeof aposGravar) => {
  aposGravar = fn;
};

/** Chamado quando a API responde 401 (sessão expirada ou terminada). */
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

// Leitura com cópia no aparelho: sem resposta em pouco tempo (rede fraca no
// campo), usa-se a cópia em vez de esperar.
const ESPERA_LEITURA_MS = 8_000;
const ESPERA_GRAVACAO_MS = 20_000;

/** fetch com limite de tempo; falha de rede = TypeError (não ApiError). */
async function pedir(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } catch (e) {
    throw new TypeError(e instanceof Error ? e.message : "network");
  } finally {
    clearTimeout(t);
  }
}

/** Converte uma resposta de erro da API em ApiError. */
export async function erroDaResposta(res: Response): Promise<ApiError> {
  let detail: unknown = null;
  try {
    detail = (await res.json()).detail;
  } catch {
    // resposta sem JSON
  }
  if (res.status === 401 && detail === "not_authenticated") onUnauthorized?.();
  if (typeof detail === "string") return new ApiError(res.status, detail);
  if (detail && typeof detail === "object" && "code" in detail) {
    const d = detail as { code: string; params?: Record<string, string | number> };
    return new ApiError(res.status, d.code, d.params ?? {});
  }
  return new ApiError(res.status, "web.error.generic");
}

async function ler<T>(path: string): Promise<T> {
  const copia = await lerResposta(path);
  let res: Response;
  try {
    res = await pedir(`/api${path}`, { credentials: "same-origin" }, copia ? ESPERA_LEITURA_MS : 60_000);
  } catch (e) {
    // Sem rede: a última cópia guardada no aparelho.
    if (copia) {
      semRede();
      return copia.dados as T;
    }
    semRede();
    throw e;
  }
  comRede();
  if (res.ok) {
    const dados = (await res.json()) as T;
    void guardarResposta(path, dados);
    return dados;
  }
  throw await erroDaResposta(res);
}

async function gravar<T>(path: string, method: Exclude<Method, "GET">, body?: unknown): Promise<T> {
  const id = novoId();
  const feitoEm = hojeLocal();
  const headers: Record<string, string> = { "X-Pedido": id, "X-Feito-Em": feitoEm };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await pedir(
      `/api${path}`,
      { method, credentials: "same-origin", headers, body: body !== undefined ? JSON.stringify(body) : undefined },
      ESPERA_GRAVACAO_MS,
    );
  } catch (e) {
    semRede();
    // Ao abrir o Trabalho diário cria as 1.as observações: sem rede, não faz nada.
    if (path === "/trabalho/gerar") return { criadas: 0 } as T;
    if (!aceitaOffline(path)) throw new ApiError(0, "web.offline.needs_network");
    await porNaFila({ id, metodo: method, caminho: path, corpo: body, feitoEm });
    void e;
    aposGravar?.(method, path, body);
    return { offline: true, id } as T;
  }
  comRede();
  if (res.ok) {
    const dados = (await res.json()) as T;
    aposGravar?.(method, path, body);
    return dados;
  }
  throw await erroDaResposta(res);
}

export async function api<T>(path: string, method: Method = "GET", body?: unknown): Promise<T> {
  return method === "GET" ? ler<T>(path) : gravar<T>(path, method, body);
}

export const qs = (params: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") s.set(k, String(v));
  return s.toString();
};
