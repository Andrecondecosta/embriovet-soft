import dayjs from "dayjs";
import { Tag } from "antd";

import { useT } from "../i18n/I18n";
import { dataCurta } from "./csv";

/** Estado da última inseminação de uma égua (o que a receção diz ao dono). */
export interface Repro {
  data_inseminacao: string | null;
  resultado: string;
  ultimo_dg?: { etapa: string; resultado: string; data: string } | null;
  /** Receptora: o embrião que recebeu ("mãe × pai"). */
  embriao?: string | null;
  /** Dadora: a transferência de embrião desta inseminação. */
  transferencia?: { data: string; transferido: boolean; congelados: number } | null;
  /** O próximo passo marcado: transferência de embrião (TE) ou diagnóstico (DG). */
  marcado?: { tipo: "TE" | "DG"; data: string } | null;
}

/** "Gestante · D+28 ✓ 12/05", "Inseminada há 9 d · TE 18/12", "Vazia · D+14 12/05". */
export function useEstadoReprodutivo() {
  const t = useT();
  return (r: Repro | null | undefined): { texto: string; cor: string } | null => {
    if (!r || !r.data_inseminacao) return null;
    const tr = r.transferencia;
    if (tr)
      return tr.transferido
        ? { texto: t("web.embryo.state.transferred", { data: dataCurta(tr.data) }), cor: "purple" }
        : tr.congelados > 0
          ? { texto: t("web.embryo.state.frozen_n", { n: tr.congelados, data: dataCurta(tr.data) }), cor: "cyan" }
          : { texto: t("web.embryo.state.none", { data: dataCurta(tr.data) }), cor: "default" };
    const dg = r.ultimo_dg;
    const dgTexto = dg ? `${dg.etapa} ${t(`web.animal.dg_result.${dg.resultado}`)} ${dataCurta(dg.data)}` : null;
    // O que está marcado (TE 18/12, DG 24/12) — o DG já não se calcula sozinho.
    const marcado = r.marcado && `${r.marcado.tipo} ${dataCurta(r.marcado.data)}`;
    if (r.resultado === "gestacao_confirmada")
      return { texto: [t("web.repro.pregnant"), r.embriao && `(${r.embriao})`, dgTexto, marcado].filter(Boolean).join(" · "), cor: "green" };
    if (r.resultado === "falhou") return { texto: [t("web.repro.empty"), dgTexto].filter(Boolean).join(" · "), cor: "default" };
    const dias = dayjs().startOf("day").diff(dayjs(r.data_inseminacao), "day");
    const inicio = r.embriao ? t("web.embryo.state.recipient", { embriao: r.embriao }) : t("web.repro.inseminated", { n: dias });
    return { texto: [inicio, marcado ?? dgTexto].filter(Boolean).join(" · "), cor: "blue" };
  };
}

export function TagReprodutivo({ r }: { r: Repro | null | undefined }) {
  const estado = useEstadoReprodutivo()(r);
  return estado ? <Tag color={estado.cor}>{estado.texto}</Tag> : null;
}
