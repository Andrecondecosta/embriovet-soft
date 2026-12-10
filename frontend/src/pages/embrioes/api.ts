import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";

export type Estagio = "morula" | "blastocisto_inicial" | "blastocisto" | "blastocisto_expandido";
export const ESTAGIOS: Estagio[] = ["morula", "blastocisto_inicial", "blastocisto", "blastocisto_expandido"];

/** Embrião congelado (num contentor do sémen) ou que já saiu. */
export interface EmbriaoCongelado {
  id: number;
  dadora_id: number | null;
  mae: string;
  pai: string | null;
  dono_id: number;
  proprietario: string | null;
  data_fecundacao: string | null;
  data_congelacao: string;
  contentor_id: number;
  contentor: string | null;
  canister: number;
  andar: number;
  estado: "congelado" | "inovulado" | "enviado" | "descartado";
  receptora: string | null;
  data_inovulacao: string | null;
  origem: string | null;
  estagio: Estagio | null;
  grau: number | null;
  dia_embriao: number | null;
  data_entrada: string | null;
  data_saida: string | null;
  saida_destino: string | null;
  saida_motivo: string | null;
}

export interface Movimento {
  embriao_id: number;
  mae: string;
  pai: string | null;
  proprietario: string | null;
  local: string;
  data: string | null;
  tipo: "congelado" | "recebido" | "inovulado" | "enviado" | "descartado";
  detalhe: string | null;
  utilizador: string | null;
}

export const useEmbrioes = (todos = false, ativo = true) =>
  useQuery({
    queryKey: ["embrioes", todos],
    enabled: ativo,
    queryFn: () => api<EmbriaoCongelado[]>(`/embrioes${todos ? "?todos=true" : ""}`),
  });

export const useMovimentosEmbrioes = () =>
  useQuery({ queryKey: ["embrioes", "movimentos"], queryFn: () => api<Movimento[]>("/embrioes/movimentos") });

export const localEmbriao = (e: { contentor: string | null; canister: number; andar: number }) =>
  `${e.contentor ?? "—"} · C${e.canister} · A${e.andar}`;

/** Escritas nos embriões: refrescam as listas, o mapa e a faturação. */
function useEmbriaoMutation<V, R>(fn: (v: V) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const k of [["embrioes"], ["mapa"], ["faturacao"]]) queryClient.invalidateQueries({ queryKey: k });
    },
  });
}

export interface ReceberIn {
  dono_id: number;
  mae_id: number | null;
  mae_nome: string | null;
  pai_nome: string;
  data_congelacao: string;
  data_entrada: string;
  origem: string | null;
  estagio: Estagio | null;
  grau: number | null;
  dia_embriao: number | null;
  embrioes: { contentor_id: number; canister: number; andar: number }[];
}
export const useReceberEmbrioes = () =>
  useEmbriaoMutation((d: ReceberIn) => api<{ recebidos: number }>("/embrioes/receber", "POST", d));

export interface SaidaIn {
  ids: number[];
  tipo: "enviado" | "descartado";
  data: string;
  destino?: string | null;
  motivo?: string | null;
}
export const useSaidaEmbrioes = () => useEmbriaoMutation((d: SaidaIn) => api<{ n: number }>("/embrioes/saida", "POST", d));
