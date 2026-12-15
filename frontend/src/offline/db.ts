// Guardado no aparelho (IndexedDB) para trabalhar sem rede:
// - "respostas": a última resposta de cada leitura, pelo endereço que o ecrã
//   usa ("/animais/12/registos") — sem rede, o ecrã lê daqui;
// - "fila": as gravações feitas sem rede, por enviar (por ordem);
// - "meta": quando chegou o último pacote, etc.

const NOME = "equicore-offline";
const VERSAO = 1;

export interface Resposta {
  caminho: string;
  dados: unknown;
  em: number;
}

export interface ItemFila {
  id: string; // = X-Pedido (o servidor não grava duas vezes)
  metodo: "POST" | "PUT" | "PATCH" | "DELETE";
  caminho: string;
  corpo?: unknown;
  feitoEm: string; // dia em que foi feito (X-Feito-Em)
  criadoEm: number;
  utilizador: string | null;
  rotulo: string;
  animal?: string | null;
  erro?: { status: number; code: string; params: Record<string, string | number> } | null;
}

let ligacao: Promise<IDBDatabase> | null = null;

function abrir(): Promise<IDBDatabase> {
  ligacao ??= new Promise((ok, falha) => {
    const r = indexedDB.open(NOME, VERSAO);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("respostas")) db.createObjectStore("respostas", { keyPath: "caminho" });
      if (!db.objectStoreNames.contains("fila")) db.createObjectStore("fila", { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => {
      ligacao = null;
      falha(r.error);
    };
  });
  return ligacao;
}

function pedido<T>(loja: string, modo: IDBTransactionMode, fazer: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return abrir().then(
    (db) =>
      new Promise<T>((ok, falha) => {
        const tx = db.transaction(loja, modo);
        const r = fazer(tx.objectStore(loja));
        tx.oncomplete = () => ok(r.result as T);
        tx.onerror = () => falha(tx.error);
        tx.onabort = () => falha(tx.error);
      }),
  );
}

// IndexedDB pode não existir (janela privada antiga): tudo falha em silêncio.
const seguro = <T>(p: Promise<T>, padrao: T) => p.catch(() => padrao);

export const lerResposta = (caminho: string) =>
  seguro(pedido<Resposta | undefined>("respostas", "readonly", (s) => s.get(caminho)), undefined);

export const guardarResposta = (caminho: string, dados: unknown) =>
  seguro(pedido("respostas", "readwrite", (s) => s.put({ caminho, dados, em: Date.now() } satisfies Resposta)), undefined);

/** Guarda muitas respostas de uma vez (o pacote). */
export async function guardarRespostas(respostas: Record<string, unknown>): Promise<void> {
  try {
    const db = await abrir();
    await new Promise<void>((ok, falha) => {
      const tx = db.transaction("respostas", "readwrite");
      const s = tx.objectStore("respostas");
      const em = Date.now();
      for (const [caminho, dados] of Object.entries(respostas)) s.put({ caminho, dados, em });
      tx.oncomplete = () => ok();
      tx.onerror = () => falha(tx.error);
    });
  } catch {
    // sem IndexedDB
  }
}

export const limparRespostas = () => seguro(pedido("respostas", "readwrite", (s) => s.clear()), undefined);

export const listarFila = () =>
  seguro(pedido<ItemFila[]>("fila", "readonly", (s) => s.getAll()), []).then((l) => l.sort((a, b) => a.criadoEm - b.criadoEm));

export const guardarNaFila = (item: ItemFila) => seguro(pedido("fila", "readwrite", (s) => s.put(item)), undefined);

export const tirarDaFila = (id: string) => seguro(pedido("fila", "readwrite", (s) => s.delete(id)), undefined);

export const lerMeta = <T>(chave: string) => seguro(pedido<T | undefined>("meta", "readonly", (s) => s.get(chave)), undefined);

export const guardarMeta = (chave: string, valor: unknown) => seguro(pedido("meta", "readwrite", (s) => s.put(valor, chave)), undefined);
