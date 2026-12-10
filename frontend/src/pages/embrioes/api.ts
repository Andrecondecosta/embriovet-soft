import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";

/** Embrião congelado (num contentor do sémen) ou já inovulado. */
export interface EmbriaoCongelado {
  id: number;
  dadora_id: number;
  mae: string;
  pai: string | null;
  dono_id: number;
  proprietario: string | null;
  data_fecundacao: string;
  data_congelacao: string;
  contentor_id: number;
  contentor: string | null;
  canister: number;
  andar: number;
  estado: "congelado" | "inovulado";
  receptora: string | null;
  data_inovulacao: string | null;
}

export const useEmbrioes = (todos = false, ativo = true) =>
  useQuery({
    queryKey: ["embrioes", todos],
    enabled: ativo,
    queryFn: () => api<EmbriaoCongelado[]>(`/embrioes${todos ? "?todos=true" : ""}`),
  });

export const localEmbriao = (e: { contentor: string | null; canister: number; andar: number }) =>
  `${e.contentor ?? "—"} · C${e.canister} · A${e.andar}`;
