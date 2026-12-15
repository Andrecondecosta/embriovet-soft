import { Tag } from "antd";

import { useT } from "../i18n/I18n";

/** Dia do ciclo da receptora (D0 = ovulação), enquanto não recebeu embrião. */
export interface Ciclo {
  dia: number;
  ovulacao: string;
  /** Pode receber embrião (D4 a D9). */
  janela_te: boolean;
  /** D10 ou mais sem embrião: sugere-se PG. */
  sugerir_pg: boolean;
}

/** "Receptora D5" (verde de D4 a D9), "Receptora D11 · PG?" (laranja). */
export function useTextoCiclo() {
  const t = useT();
  return (c: Ciclo | null | undefined) =>
    c ? { texto: t(c.sugerir_pg ? "web.embryo.cycle_pg" : "web.embryo.cycle_tag", { n: c.dia }), cor: c.sugerir_pg ? "orange" : c.janela_te ? "green" : "default" } : null;
}

export function TagCiclo({ c }: { c: Ciclo | null | undefined }) {
  const x = useTextoCiclo()(c);
  return x ? <Tag color={x.cor}>{x.texto}</Tag> : null;
}
