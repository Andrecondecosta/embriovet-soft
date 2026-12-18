import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { EscolherSemen } from "./InseminacaoFresca";
import { useOffline } from "../../offline/fila";
import { Inovulacao } from "./Inovulacao";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";
import { PlusOutlined } from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  DatePicker,
  Descriptions,
  Drawer,
  Flex,
  Input,
  InputNumber,
  Modal,
  Radio,
  Row,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import {
  Button as MButton,
  Checkbox as MCheckbox,
  DatePicker as MDatePicker,
  Dialog,
  DotLoading,
  Input as MInput,
  List,
  Popup,
  Selector,
  Stepper,
  TextArea,
} from "antd-mobile";

import { api, ApiError } from "../../api/client";
import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { useBrand } from "../../components/Brand";
import { useUser } from "../../components/User";
import { confirmar, notifySuccess, notifyWarning, useNotifyError } from "../../components/errors";
import { Cabecalho } from "../../components/mobile";
import type { Animal } from "./api";
import { FORMATO_DATA, FORMATO_DATA_HORA } from "../../components/datas";

/* Registo clínico das éguas — desenho com ovário esquerdo/direito, útero e
 * cérvix; DG (diagnóstico de gestação), TX (tratamento), ! (prioritário) e
 * INS (inseminação). Desenhado pelo utilizador em folhas (out. 2026).
 * Computador: antd; telemóvel: antd-mobile — como as outras abas da ficha. */

type Parte = "OE" | "OD" | "UT" | "CER";
type Ficha = Parte | "TX" | "OVU" | "DG";
interface Foliculo {
  // Sem tamanho só com alguma opção marcada (NS, OV, FH, MF, CL).
  tamanho: number | null; // 9 = "<10", 61 = ">60"
  achados: string[];
}
interface Ovario {
  foliculos: Foliculo[];
  comentario?: string;
}
interface Utero {
  edema: number;
  liquido: number;
  comentario?: string;
}
interface Cervix {
  grau: number;
  comentario?: string;
}
interface Tratamento {
  ocitocina?: { vezes: number; hora: string } | null;
  pg?: number;
  p4?: boolean;
  infusao?: { ab: string[]; abOutro?: string; mucolitico?: boolean; outro?: string } | null;
  zaragatoa?: boolean;
  lavagem?: number;
  /** Produtos da lavagem (vários) e outro escrito à mão. */
  lavagem_produtos?: string[];
  lavagem_outro?: string | null;
  inducao?: { data: string; produto?: string } | null;
  /** Tratamento sistémico: o que se usa. */
  sistemico?: string | null;
  marcar?: { dias: string; data?: string | null } | null;
}
export interface Dados {
  OE?: Ovario;
  OD?: Ovario;
  UT?: Utero;
  CER?: Cervix;
  TX?: Tratamento;
  OVU?: Ovulacao;
  DG?: string;
}
type SimNao = "sim" | "nao" | "nao_avaliado";
/** Confirmação de ovulação (D+1): "não avaliado" é diferente de "não". */
interface Ovulacao {
  ovulacao: SimNao;
  fh: SimNao;
}
interface Historico {
  id: number;
  data_registo: string;
  utilizador: string | null;
  prioritario: boolean;
  antigo: boolean;
  texto?: string;
  dados: Dados;
  /** Inseminação (entra na cronologia do diário, só leitura). */
  inseminacao?: {
    ref: string;
    garanhao: string | null;
    fresco: boolean;
    palhetas: number;
    resultado: string;
    data_resultado: string | null;
    observacoes: string | null;
    lotes: { lote: number; palhetas: number; producao: string | null; dono: string | null; local: string | null }[];
    /** Receptora: embrião transferido desta mãe (o pai é o garanhão), estágio e grau. */
    embriao_mae?: string | null;
    embriao_estagio?: string | null;
    embriao_grau?: number | null;
  };
  /** Dadora: transferência de embrião (para que receptora, ou sem embrião). */
  transferencia?: {
    garanhao: string | null;
    transferido: boolean;
    congelados: number;
    receptoras: { nome: string; data_diagnostico: string | null; resultado: string | null; estagio: string | null; grau: number | null }[];
  };
  /** Tratamento marcado, confirmado no Trabalho diário (quem fez e a observação). */
  tratamento?: { texto: string; observacoes: string | null };
}
/** Inseminação, transferência ou tratamento feito: linhas só de leitura no historial. */
const soLeitura = (h: Historico) => !!(h.inseminacao || h.transferencia || h.tratamento);

/** "Rubi Real · Sémen fresco · Pendente" / "… · Congelado 2 palhetas · …". */
function useTextoInseminacao() {
  const t = useT();
  return (i: NonNullable<Historico["inseminacao"]>) =>
    [
      i.embriao_mae ? `${i.embriao_mae} × ${i.garanhao ?? "—"}` : i.garanhao ?? "—",
      !i.embriao_mae && (i.fresco ? t("web.insem.fresh.label") : `${t("web.insem.kind.frozen")} ${t("web.billing.straws", { count: i.palhetas })}`),
      i.embriao_estagio && t(`web.embryo.stage.${i.embriao_estagio}`),
      i.embriao_grau && `G${i.embriao_grau}`,
      t(`web.animal.result.${i.resultado}`),
    ]
      .filter(Boolean)
      .join(" · ");
}
const chaveHistorico = (h: Historico) => `${h.inseminacao ? "i" : h.transferencia ? "t" : h.tratamento ? "x" : h.antigo ? "a" : "n"}${h.id}`;

/** "Bela de Évora (DG 16/12 · Pendente) · 2 congelados" / "Sem embrião". */
function useTextoTransferencia() {
  const t = useT();
  return (x: NonNullable<Historico["transferencia"]>) =>
    [
      x.transferido
        ? x.receptoras
            .map(
              (r) =>
                `→ ${r.nome} (${[
                  r.estagio && t(`web.embryo.stage.${r.estagio}`),
                  r.grau && `G${r.grau}`,
                  r.data_diagnostico && `DG ${dayjs(r.data_diagnostico).format("DD/MM")}`,
                  r.resultado && t(`web.animal.result.${r.resultado}`),
                ]
                  .filter(Boolean)
                  .join(" · ")})`,
            )
            .join(", ")
        : x.congelados > 0
          ? t("web.embryo.not_transferred")
          : t("web.embryo.none"),
      x.garanhao && `${t("label.garanhao")} ${x.garanhao}`,
      x.congelados > 0 && t("web.embryo.n_frozen", { n: x.congelados }),
    ]
      .filter(Boolean)
      .join(" · ");
}
interface Resposta {
  cliente: string | null;
  local: string | null;
  garanhao: string | null;
  estadia_ativa: boolean;
  historico: Historico[];
  /** Tarefas de hoje que obrigam a responder (o registo fecha-as). */
  pede: { ovulacao: boolean; dg: boolean };
  tratamentos_anteriores: { data_registo: string; texto: string }[];
  antibioticos: string[];
  infusoes: string[];
  sistemicos?: string[];
  lavagens?: string[];
}
interface Novo {
  id?: number; // a corrigir um registo existente
  data: string;
  dados: Dados;
  prioritario: boolean;
}

const ACHADOS = ["NS", "OV", "FH", "MF", "CL"];
const EDEMA = ["0", "+", "++", "+++", "++++"];
const LIQUIDO = ["0", "<2 cm", "+", "++", "+++"];
const HORAS = ["8h", "10h", "12h", "14h", "16h"];
const SIM_NAO: SimNao[] = ["sim", "nao", "nao_avaliado"];
const DGS = ["Positivo", "Negativo", "Inconclusivo", "Sem exame"];
/** Qualquer opção marcada (NS, OV, FH, MF, CL) dispensa o tamanho. */
const precisaTamanho = (f: Foliculo) => f.tamanho == null && !f.achados.length;
const mm = (n: number | null) => (n == null ? "—" : n <= 9 ? "<10" : n >= 61 ? ">60" : String(n));

/** Resumo curto de cada parte (tabela, desenho). */
export function useResumo() {
  const t = useT();
  const cervix = (g: number) => t(`web.registo.cervix.${g}`);
  const tx = (x?: Tratamento) => {
    if (!x) return "";
    const inf = x.infusao;
    return [
      // "N×" só nos registos antigos com mais de uma vez.
      x.ocitocina && `${t("web.registo.tx.ocitocina")} ${x.ocitocina.vezes > 1 ? `${x.ocitocina.vezes}× ` : ""}${x.ocitocina.hora}`,
      x.pg && (x.pg > 1 ? `PG ${x.pg}×` : "PG"),
      x.p4 && "P4",
      inf &&
        `${t("web.registo.tx.infusao")} ${[...inf.ab, inf.abOutro, inf.mucolitico && t("web.registo.tx.mucolitico"), inf.outro].filter(Boolean).join(" + ")}`,
      x.zaragatoa && t("web.registo.tx.zaragatoa"),
      x.lavagem &&
        [t("web.registo.tx.lavagem"), x.lavagem > 1 && `${x.lavagem}×`, [...(x.lavagem_produtos ?? []), x.lavagem_outro].filter(Boolean).join(" + ")]
          .filter(Boolean)
          .join(" "),
      x.inducao &&
        `${t("web.registo.tx.inducao")} ${x.inducao.produto ? `${x.inducao.produto} ` : ""}${dayjs(x.inducao.data).format("DD/MM HH:mm")}`,
      x.sistemico && `${t("web.registo.tx.sistemico")} ${x.sistemico}`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (d: Dados, f: Ficha): string => {
    if (f === "OE" || f === "OD") return d[f]?.foliculos.map((x) => [x.tamanho != null && `${mm(x.tamanho)} mm`, ...x.achados].filter(Boolean).join(" ")).join(" · ") ?? "";
    if (f === "UT") return d.UT ? `Ed ${EDEMA[d.UT.edema]} · ${t("web.registo.liquid_short")} ${LIQUIDO[d.UT.liquido]}` : "";
    if (f === "CER") return d.CER ? cervix(d.CER.grau) : "";
    if (f === "DG") return d.DG ? t(`web.registo.dg.${d.DG}`) : "";
    if (f === "OVU")
      return d.OVU
        ? `${t("web.registo.ovulation")}: ${t(`web.registo.sn.${d.OVU.ovulacao}`)} · FH: ${t(`web.registo.sn.${d.OVU.fh}`)}`
        : "";
    return tx(d.TX);
  };
}

// ── Campos (antd no computador, antd-mobile no telemóvel) ───────────────────

interface Op {
  label: string;
  value: string;
}

/** Uma opção de várias (botões). */
function Escolha({ opcoes, valor, onChange }: { opcoes: Op[]; valor?: string; onChange: (v: string) => void }) {
  if (useIsMobile())
    return (
      <Selector
        columns={Math.min(opcoes.length, 5)}
        showCheckMark={false}
        value={valor != null ? [valor] : []}
        onChange={(v) => v[0] != null && onChange(v[0])}
        options={opcoes}
        style={{ "--padding": "6px 0" } as React.CSSProperties}
      />
    );
  return <Radio.Group optionType="button" buttonStyle="solid" options={opcoes} value={valor} onChange={(e) => onChange(e.target.value)} />;
}

/** Várias opções ao mesmo tempo. */
function Multiplas({ opcoes, valor, onChange }: { opcoes: string[]; valor: string[]; onChange: (v: string[]) => void }) {
  if (useIsMobile())
    return (
      <Selector
        multiple
        columns={Math.min(opcoes.length, 5)}
        showCheckMark={false}
        value={valor}
        onChange={onChange}
        options={opcoes.map((a) => ({ label: a, value: a }))}
        style={{ "--padding": "6px 0" } as React.CSSProperties}
      />
    );
  return <Checkbox.Group options={opcoes} value={valor} onChange={(v) => onChange(v as string[])} />;
}

/** Tamanho do folículo em mm (9 = "<10", 61 = ">60"). */
/** Tamanho do folículo: começa vazio — um valor só fica gravado se for medido. */
function Tamanho({ valor, onChange }: { valor: number | null; onChange: (v: number | null) => void }) {
  const parser = (s?: string) =>
    !s ? (null as unknown as number) : s.startsWith("<") ? 9 : s.startsWith(">") ? 61 : Number(s.replace(/\D/g, ""));
  if (useIsMobile())
    return (
      <Stepper
        allowEmpty
        min={9}
        max={61}
        digits={0}
        value={valor}
        formatter={(v) => (v == null ? "" : mm(v))}
        parser={parser}
        onChange={(v) => onChange(v ?? null)}
      />
    );
  return (
    <InputNumber
      min={9}
      max={61}
      value={valor}
      placeholder="mm"
      formatter={(v) => (v == null || String(v) === "" ? "" : mm(Number(v)))}
      parser={parser}
      onChange={(v) => onChange(v ?? null)}
      suffix="mm"
      style={{ width: 110 }}
    />
  );
}

function Marca({ ativo, onChange, children }: { ativo: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  if (useIsMobile())
    return (
      <MCheckbox checked={ativo} onChange={onChange} style={{ "--icon-size": "18px", "--font-size": "15px" } as React.CSSProperties}>
        {children}
      </MCheckbox>
    );
  return (
    <Checkbox checked={ativo} onChange={(e) => onChange(e.target.checked)}>
      {children}
    </Checkbox>
  );
}

const caixaM: React.CSSProperties = { background: "#f5f5f5", borderRadius: 6, padding: "6px 8px" };

function Texto({ valor, onChange, placeholder }: { valor?: string; onChange: (v: string) => void; placeholder: string }) {
  if (useIsMobile()) return <MInput placeholder={placeholder} value={valor ?? ""} onChange={onChange} style={caixaM} />;
  return <Input placeholder={placeholder} value={valor ?? ""} onChange={(e) => onChange(e.target.value)} />;
}

function Comentario({ value, onChange }: { value?: string; onChange: (v: string) => void }) {
  const t = useT();
  if (useIsMobile())
    return (
      <TextArea placeholder={t("web.registo.comment")} value={value ?? ""} onChange={onChange} autoSize={{ minRows: 2 }} style={caixaM} />
    );
  return (
    <Input.TextArea
      placeholder={t("web.registo.comment")}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value)}
      autoSize={{ minRows: 2 }}
    />
  );
}

/** Data (e hora). Computador: DatePicker do antd; telemóvel: botão + roda. */
function DataHora({
  valor,
  onChange,
  hora = true,
  futuro,
}: {
  valor: string;
  onChange: (v: string) => void;
  hora?: boolean;
  futuro?: boolean; // true = só futuro; false = só passado
}) {
  const [aberto, setAberto] = useState(false);
  const fmt = hora ? "DD/MM/YYYY HH:mm" : "DD/MM/YYYY";
  const iso = (d: dayjs.Dayjs) => (hora ? d.format("YYYY-MM-DDTHH:mm:ss") : d.format("YYYY-MM-DD"));
  if (useIsMobile())
    return (
      <>
        <MButton size="small" onClick={() => setAberto(true)}>
          {dayjs(valor).format(fmt)}
        </MButton>
        <MDatePicker
          visible={aberto}
          precision={hora ? "minute" : "day"}
          onClose={() => setAberto(false)}
          value={new Date(hora ? valor : `${valor}T12:00:00`)}
          min={futuro === true ? new Date() : undefined}
          max={futuro === false ? new Date() : undefined}
          onConfirm={(d) => onChange(iso(dayjs(d)))}
        />
      </>
    );
  return (
    <DatePicker
      allowClear={false}
      showTime={hora ? { format: "HH:mm" } : false}
      format={hora ? FORMATO_DATA_HORA : FORMATO_DATA}
      value={dayjs(valor)}
      disabledDate={(d) => (futuro === true ? d.isBefore(dayjs(), "day") : futuro === false ? d.isAfter(dayjs(), "day") : false)}
      onChange={(d) => d && onChange(iso(d))}
    />
  );
}

function Seccao({ titulo, children, direita }: { titulo: string; children: ReactNode; direita?: ReactNode }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <Flex justify="space-between" align="center" style={{ marginBottom: 4 }}>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {titulo}
        </Typography.Text>
        {direita}
      </Flex>
      {children}
    </div>
  );
}

function Ajuda({ children }: { children: ReactNode }) {
  return (
    <Typography.Text type="secondary" style={{ fontSize: 12, display: "block", marginTop: 4 }}>
      {children}
    </Typography.Text>
  );
}

function Falta({ children }: { children: ReactNode }) {
  return (
    <Typography.Text type="danger" style={{ display: "block", fontSize: 12, marginTop: 8 }}>
      {children}
    </Typography.Text>
  );
}

function Guardar({ onClick, children }: { onClick: () => void; children?: ReactNode }) {
  const t = useT();
  if (useIsMobile())
    return (
      <MButton block color="primary" style={{ marginTop: 12 }} onClick={onClick}>
        {children ?? t("btn.save")}
      </MButton>
    );
  return (
    <Button block type="primary" style={{ marginTop: 12 }} onClick={onClick}>
      {children ?? t("btn.save")}
    </Button>
  );
}

const indices = (valores: string[]): Op[] => valores.map((label, i) => ({ label, value: String(i) }));

// ── Fichas ──────────────────────────────────────────────────────────────────

function FichaOvario({ atual, onGuardar }: { atual?: Ovario; onGuardar: (v: Ovario) => void }) {
  const t = useT();
  const isMobile = useIsMobile();
  const [ov, setOv] = useState<Ovario>(atual ?? { foliculos: [{ tamanho: null, achados: [] }] });
  const [falta, setFalta] = useState(false);
  const mudar = (i: number, f: Partial<Foliculo>) =>
    setOv((o) => ({ ...o, foliculos: o.foliculos.map((x, j) => (j === i ? { ...x, ...f } : x)) }));
  const remover = (i: number) => setOv((o) => ({ ...o, foliculos: o.foliculos.filter((_, j) => j !== i) }));
  return (
    <>
      {ov.foliculos.map((f, i) => (
        <Seccao
          key={i}
          titulo={t("web.registo.follicle", { n: i + 1 })}
          direita={
            i > 0 &&
            (isMobile ? (
              <MButton size="mini" color="danger" fill="none" onClick={() => remover(i)}>
                {t("btn.remove")}
              </MButton>
            ) : (
              <Button size="small" type="link" danger onClick={() => remover(i)}>
                {t("btn.remove")}
              </Button>
            ))
          }
        >
          <Flex vertical gap={6}>
            <Tamanho valor={f.tamanho} onChange={(v) => mudar(i, { tamanho: v })} />
            <Multiplas opcoes={ACHADOS} valor={f.achados} onChange={(v) => mudar(i, { achados: v })} />
          </Flex>
        </Seccao>
      ))}
      <Ajuda>{t("web.registo.findings_legend")}</Ajuda>
      <div style={{ margin: "10px 0" }}>
        {isMobile ? (
          <MButton block size="small" onClick={() => setOv((o) => ({ ...o, foliculos: [...o.foliculos, { tamanho: null, achados: [] }] }))}>
            + {t("web.registo.add_follicle")}
          </MButton>
        ) : (
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={() => setOv((o) => ({ ...o, foliculos: [...o.foliculos, { tamanho: null, achados: [] }] }))}
          >
            {t("web.registo.add_follicle")}
          </Button>
        )}
        <Ajuda>{t("web.registo.follicle_hint")}</Ajuda>
      </div>
      <Comentario value={ov.comentario} onChange={(v) => setOv({ ...ov, comentario: v })} />
      {falta && <Falta>{t("web.registo.size_missing")}</Falta>}
      <Guardar onClick={() => (ov.foliculos.some(precisaTamanho) ? setFalta(true) : onGuardar(ov))} />
    </>
  );
}

function FichaUtero({ atual, onGuardar }: { atual?: Utero; onGuardar: (v: Utero) => void }) {
  const t = useT();
  // Sem valor por defeito: o edema e o líquido têm de ser escolhidos.
  const [u, setU] = useState<Partial<Utero>>(atual ?? {});
  const [falta, setFalta] = useState(false);
  return (
    <>
      <Seccao titulo={t("web.registo.edema")}>
        <Escolha
          opcoes={indices(EDEMA)}
          valor={u.edema == null ? undefined : String(u.edema)}
          onChange={(v) => setU({ ...u, edema: Number(v) })}
        />
      </Seccao>
      <Seccao titulo={t("web.registo.liquid")}>
        <Escolha
          opcoes={indices(LIQUIDO)}
          valor={u.liquido == null ? undefined : String(u.liquido)}
          onChange={(v) => setU({ ...u, liquido: Number(v) })}
        />
      </Seccao>
      <Comentario value={u.comentario} onChange={(v) => setU({ ...u, comentario: v })} />
      {falta && <Falta>{t("web.registo.choose_all")}</Falta>}
      <Guardar onClick={() => (u.edema == null || u.liquido == null ? setFalta(true) : onGuardar(u as Utero))} />
    </>
  );
}

function FichaCervix({ atual, onGuardar }: { atual?: Cervix; onGuardar: (v: Cervix) => void }) {
  const t = useT();
  const [c, setC] = useState<Partial<Cervix>>(atual ?? {});
  const [falta, setFalta] = useState(false);
  return (
    <>
      <Seccao titulo={t("web.registo.grade")}>
        <Escolha
          opcoes={[1, 2, 3].map((g) => ({ label: t(`web.registo.cervix.${g}`), value: String(g) }))}
          valor={c.grau == null ? undefined : String(c.grau)}
          onChange={(v) => setC({ ...c, grau: Number(v) })}
        />
      </Seccao>
      <Comentario value={c.comentario} onChange={(v) => setC({ ...c, comentario: v })} />
      {falta && <Falta>{t("web.registo.choose_all")}</Falta>}
      <Guardar onClick={() => (c.grau == null ? setFalta(true) : onGuardar(c as Cervix))} />
    </>
  );
}

function FichaDG({ atual, onGuardar }: { atual?: string; onGuardar: (v: string | undefined) => void }) {
  const t = useT();
  const [v, setV] = useState(atual ?? "");
  return (
    <>
      {/* Sem escolha nada fica destacado; "Não registar DG" é só um botão para limpar. */}
      <Escolha opcoes={DGS.map((d) => ({ label: t(`web.registo.dg.${d}`), value: d }))} valor={v || undefined} onChange={setV} />
      {v && (
        <div style={{ marginTop: 6 }}>
          <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setV("")}>
            {t("web.registo.dg.none")}
          </Button>
        </div>
      )}
      <Ajuda>{t("web.registo.dg_help")}</Ajuda>
      <Guardar onClick={() => onGuardar(v || undefined)} />
    </>
  );
}

function FichaOVU({ atual, onGuardar }: { atual?: Ovulacao; onGuardar: (v: Ovulacao | undefined) => void }) {
  const t = useT();
  const [o, setO] = useState<Partial<Ovulacao>>(atual ?? {});
  const [falta, setFalta] = useState(false);
  const opcoes = SIM_NAO.map((v) => ({ label: t(`web.registo.sn.${v}`), value: v }));
  return (
    <>
      <Seccao titulo={t("web.registo.ovulation")}>
        <Escolha opcoes={opcoes} valor={o.ovulacao} onChange={(v) => setO({ ...o, ovulacao: v as SimNao })} />
      </Seccao>
      <Seccao titulo={t("web.registo.fh")}>
        <Escolha opcoes={opcoes} valor={o.fh} onChange={(v) => setO({ ...o, fh: v as SimNao })} />
      </Seccao>
      <Ajuda>{t("web.registo.ovu_help")}</Ajuda>
      {falta && <Falta>{t("web.registo.choose_all")}</Falta>}
      <Guardar onClick={() => (!o.ovulacao || !o.fh ? setFalta(true) : onGuardar(o as Ovulacao))} />
    </>
  );
}

function FichaTX({ r, atual, onGuardar }: { r: Resposta; atual?: Tratamento; onGuardar: (v: Tratamento | undefined) => void }) {
  const t = useT();
  const resumo = useResumo();
  const [x, setX] = useState<Tratamento>(atual ?? {});
  const inf = x.infusao ?? { ab: [] };
  const linha = (rotulo: string, ativo: boolean, alternar: () => void, conteudo?: ReactNode) => (
    <div style={{ borderBottom: "1px solid #f0f0f0", padding: "8px 0" }}>
      <Marca ativo={ativo} onChange={alternar}>
        {rotulo}
      </Marca>
      {ativo && conteudo && (
        <Flex vertical gap={6} style={{ marginTop: 6, paddingLeft: 24 }}>
          {conteudo}
        </Flex>
      )}
    </div>
  );
  // Sistémico ligado = texto (mesmo vazio enquanto se escreve); desligado = null.
  const sistemico = (x.sistemico ?? "").trim();
  const vazio = !x.ocitocina && !x.pg && !x.p4 && !x.infusao && !x.zaragatoa && !x.lavagem && !x.inducao && !sistemico;

  return (
    <>
      <Seccao titulo={t("web.registo.previous_tx")}>
        {!r.tratamentos_anteriores.length ? (
          <Typography.Text type="secondary">—</Typography.Text>
        ) : (
          r.tratamentos_anteriores.map((a) => (
            <div key={a.data_registo} style={{ fontSize: 12 }}>
              <b>{dayjs(a.data_registo).format("DD/MM")}</b> · {a.texto}
            </div>
          ))
        )}
      </Seccao>
      {linha(
        t("web.registo.tx.ocitocina"),
        !!x.ocitocina,
        () => setX({ ...x, ocitocina: x.ocitocina ? null : { vezes: 1, hora: "8h" } }),
        x.ocitocina && (
          <Escolha
            opcoes={HORAS.map((h) => ({ label: h, value: h }))}
            valor={x.ocitocina.hora}
            onChange={(h) => setX({ ...x, ocitocina: { ...x.ocitocina!, hora: h } })}
          />
        ),
      )}
      {linha("PG", !!x.pg, () => setX({ ...x, pg: x.pg ? 0 : 1 }))}
      {linha("P4", !!x.p4, () => setX({ ...x, p4: !x.p4 }))}
      {linha(
        t("web.registo.tx.infusao"),
        !!x.infusao,
        () => setX({ ...x, infusao: x.infusao ? null : inf }),
        <>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("web.registo.antibiotic")}
          </Typography.Text>
          <Multiplas opcoes={r.antibioticos} valor={inf.ab} onChange={(v) => setX({ ...x, infusao: { ...inf, ab: v } })} />
          <Texto
            placeholder={t("web.registo.other_antibiotic")}
            valor={inf.abOutro}
            onChange={(v) => setX({ ...x, infusao: { ...inf, abOutro: v } })}
          />
          <Marca ativo={!!inf.mucolitico} onChange={(on) => setX({ ...x, infusao: { ...inf, mucolitico: on } })}>
            {t("web.registo.tx.mucolitico")}
          </Marca>
          {r.infusoes.length > 0 && (
            <Escolha
              opcoes={r.infusoes.map((a) => ({ label: a, value: a }))}
              valor={inf.outro}
              onChange={(v) => setX({ ...x, infusao: { ...inf, outro: v } })}
            />
          )}
          <Texto
            placeholder={t("web.registo.other_infusion")}
            valor={inf.outro}
            onChange={(v) => setX({ ...x, infusao: { ...inf, outro: v } })}
          />
        </>,
      )}
      {linha(t("web.registo.tx.zaragatoa"), !!x.zaragatoa, () => setX({ ...x, zaragatoa: !x.zaragatoa }))}
      {linha(
        t("web.registo.tx.lavagem"),
        !!x.lavagem,
        () => setX({ ...x, lavagem: x.lavagem ? 0 : 1, ...(x.lavagem ? { lavagem_produtos: [], lavagem_outro: null } : {}) }),
        <>
          <Multiplas
            opcoes={r.lavagens ?? ["Betadine", "Vinagre", "DMSO"]}
            valor={x.lavagem_produtos ?? []}
            onChange={(v) => setX({ ...x, lavagem_produtos: v })}
          />
          <Texto placeholder={t("web.registo.other_wash")} valor={x.lavagem_outro ?? undefined} onChange={(v) => setX({ ...x, lavagem_outro: v })} />
        </>,
      )}
      {linha(
        t("web.registo.tx.inducao"),
        !!x.inducao,
        () =>
          setX({
            ...x,
            // Por omissão, agora (a hora a que se faz a indução); muda-se se for marcada.
            inducao: x.inducao ? null : { data: dayjs().second(0).format("YYYY-MM-DDTHH:mm:ss") },
          }),
        x.inducao && (
          <>
            <Texto
              placeholder={t("web.registo.product_optional")}
              valor={x.inducao.produto}
              onChange={(v) => setX({ ...x, inducao: { ...x.inducao!, produto: v } })}
            />
            <div>
              <span style={{ color: "#888", fontSize: 12, marginRight: 6 }}>{t("web.registo.induction_time")}</span>
              <DataHora valor={x.inducao.data} onChange={(d) => setX({ ...x, inducao: { ...x.inducao!, data: d } })} />
            </div>
          </>
        ),
      )}

      {linha(
        t("web.registo.tx.sistemico"),
        x.sistemico != null,
        () => setX({ ...x, sistemico: x.sistemico != null ? null : "" }),
        <>
          {(r.sistemicos ?? []).length > 0 && (
            <Escolha
              opcoes={(r.sistemicos ?? []).map((a) => ({ label: a, value: a }))}
              valor={x.sistemico ?? undefined}
              onChange={(v) => setX({ ...x, sistemico: v })}
            />
          )}
          <Texto placeholder={t("web.registo.systemic_ph")} valor={x.sistemico ?? undefined} onChange={(v) => setX({ ...x, sistemico: v })} />
        </>,
      )}

      <div style={{ padding: "12px 0 4px" }}>
        <Marca ativo={!!x.marcar} onChange={(on) => setX({ ...x, marcar: on ? { dias: "1" } : null })}>
          <b>{t("web.registo.mark_tx")}</b>
        </Marca>
        {x.marcar && (
          <Flex vertical gap={6} style={{ marginTop: 6, paddingLeft: 24 }}>
            <Escolha
              opcoes={[
                { label: t("web.registo.in_days", { n: 1 }), value: "1" },
                { label: t("web.registo.in_days", { n: 2 }), value: "2" },
                { label: t("web.registo.in_days", { n: 3 }), value: "3" },
                { label: t("web.registo.agenda"), value: "agenda" },
              ]}
              valor={x.marcar.dias}
              onChange={(v) =>
                setX({
                  ...x,
                  marcar: { dias: v, data: v === "agenda" ? (x.marcar?.data ?? dayjs().add(1, "day").format("YYYY-MM-DD")) : null },
                })
              }
            />
            {x.marcar.dias === "agenda" && x.marcar.data && (
              <div>
                <DataHora hora={false} futuro valor={x.marcar.data} onChange={(d) => setX({ ...x, marcar: { ...x.marcar!, data: d } })} />
              </div>
            )}
            <Ajuda>{t("web.registo.mark_tx_help")}</Ajuda>
          </Flex>
        )}
      </div>

      {!vazio && <Ajuda>{resumo({ TX: x }, "TX")}</Ajuda>}
      <Guardar onClick={() => onGuardar(vazio ? undefined : { ...x, sistemico: sistemico || null })}>{t("web.registo.save_tx")}</Guardar>
    </>
  );
}

// ── Desenho com os 4 pontos ─────────────────────────────────────────────────

function Desenho({ dados, onTocar }: { dados: Dados; onTocar: (p: Parte) => void }) {
  const { primary_color } = useBrand();
  const resumo = useResumo();
  const ponto = (p: Parte, cx: number, cy: number, r: number) => {
    const feito = !!dados[p];
    return (
      <g onClick={() => onTocar(p)} style={{ cursor: "pointer" }}>
        <circle cx={cx} cy={cy} r={r + 12} fill="transparent" />
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill={feito ? `${primary_color}22` : "#fff"}
          stroke={feito ? primary_color : "#bfbfbf"}
          strokeWidth={1.5}
        />
        <text x={cx} y={cy + 5} textAnchor="middle" fontSize={14} fontWeight={600} fill={feito ? primary_color : "#595959"}>
          {p}
        </text>
        {feito && (
          <text x={cx} y={cy + r + 15} textAnchor="middle" fontSize={11} fill="#8c8c8c">
            {resumo(dados, p).slice(0, 24)}
          </text>
        )}
      </g>
    );
  };
  return (
    <svg viewBox="0 0 360 320" style={{ width: "100%", maxWidth: 300, display: "block", margin: "0 auto", touchAction: "manipulation" }}>
      <path
        d="M70 70 C 95 120, 140 150, 170 175 L 190 175 C 220 150, 265 120, 290 70"
        fill="none"
        stroke="#ecd3d3"
        strokeWidth={18}
        strokeLinecap="round"
      />
      <path d="M180 175 L 180 255" stroke="#ecd3d3" strokeWidth={28} strokeLinecap="round" />
      {ponto("OE", 60, 58, 26)}
      {ponto("OD", 300, 58, 26)}
      {ponto("UT", 180, 182, 30)}
      {ponto("CER", 180, 278, 24)}
    </svg>
  );
}

// ── Detalhe de um registo (tudo, com comentários) ───────────────────────────

/** Linhas [título, conteúdo] do registo inteiro — Descriptions no computador, List no telemóvel. */
function useLinhasDetalhe() {
  const t = useT();
  const resumo = useResumo();
  return (h: Historico): [string, ReactNode][] => {
    if (h.tratamento) {
      const linhas: [string, ReactNode][] = [[t("web.task.tratamento"), h.tratamento.texto]];
      if (h.tratamento.observacoes) linhas.push([t("web.daily.done_notes"), h.tratamento.observacoes]);
      return linhas;
    }
    if (h.transferencia) {
      const x = h.transferencia;
      const linhas: [string, ReactNode][] = [[t("label.garanhao"), x.garanhao ?? "—"]];
      if (!x.transferido) linhas.push([t("web.embryo.embryo"), t(x.congelados > 0 ? "web.embryo.not_transferred" : "web.embryo.none")]);
      for (const r of x.receptoras)
        linhas.push([
          t("web.embryo.col.recipient"),
          [
            r.nome,
            r.estagio && t(`web.embryo.stage.${r.estagio}`),
            r.grau && `G${r.grau}`,
            r.data_diagnostico && `DG ${dayjs(r.data_diagnostico).format("DD/MM/YYYY")}`,
            r.resultado && t(`web.animal.result.${r.resultado}`),
          ]
            .filter(Boolean)
            .join(" · "),
        ]);
      if (x.congelados > 0) linhas.push([t("web.embryo.frozen"), String(x.congelados)]);
      return linhas;
    }
    if (h.inseminacao) {
      const i = h.inseminacao;
      const linhas: [string, ReactNode][] = [
        [t("label.garanhao"), i.garanhao ?? "—"],
        [t("web.insem.kind.title"), i.fresco ? t("web.insem.fresh.label") : `${t("web.insem.kind.frozen")} · ${t("web.billing.straws", { count: i.palhetas })}`],
      ];
      for (const l of i.lotes)
        linhas.push([
          t("web.registo.lot", { id: l.lote }),
          [t("web.billing.straws", { count: l.palhetas }), l.producao && `${t("web.registo.produced")} ${l.producao}`, l.dono, l.local]
            .filter(Boolean)
            .join(" · "),
        ]);
      linhas.push([
        t("web.registo.result"),
        `${t(`web.animal.result.${i.resultado}`)}${i.data_resultado ? ` · ${dayjs(i.data_resultado).format("DD/MM/YYYY")}` : ""}`,
      ]);
      if (i.observacoes) linhas.push([t("web.stays.form.notes"), i.observacoes]);
      return linhas;
    }
    if (h.antigo) return [[t("web.registo.old"), h.texto || "—"]];
    const d = h.dados;
    const com = (corpo: ReactNode, comentario?: string) => (
      <>
        {corpo}
        {comentario && (
          <Typography.Text type="secondary" italic style={{ display: "block" }}>
            “{comentario}”
          </Typography.Text>
        )}
      </>
    );
    const linhas: [string, ReactNode][] = [];
    for (const p of ["OE", "OD"] as const)
      if (d[p])
        linhas.push([
          t(`web.registo.part.${p}`),
          com(
            d[p]!.foliculos.map((f, i) => (
              <div key={i}>
                {t("web.registo.follicle", { n: i + 1 })}:{" "}
                {f.tamanho != null ? (
                  <>
                    <b>{mm(f.tamanho)}</b>
                    {f.achados.length > 0 && ` · ${f.achados.join(", ")}`}
                  </>
                ) : (
                  <b>{f.achados.join(", ")}</b>
                )}
              </div>
            )),
            d[p]!.comentario,
          ),
        ]);
    if (d.UT) linhas.push([t("web.registo.part.UT"), com(resumo(d, "UT"), d.UT.comentario)]);
    if (d.CER) linhas.push([t("web.registo.part.CER"), com(resumo(d, "CER"), d.CER.comentario)]);
    if (d.OVU) linhas.push([t("web.registo.part.OVU"), resumo(d, "OVU")]);
    if (d.DG) linhas.push([t("web.registo.part.DG"), resumo(d, "DG")]);
    if (d.TX)
      linhas.push([
        t("web.registo.part.TX"),
        <>
          {resumo(d, "TX") || "—"}
          {d.TX.marcar && (
            <Typography.Text type="secondary" style={{ display: "block" }}>
              {t("web.registo.next_dose")}:{" "}
              {(d.TX.marcar.dias === "agenda" ? dayjs(d.TX.marcar.data) : dayjs(h.data_registo).add(Number(d.TX.marcar.dias), "day")).format("DD/MM/YYYY")}
            </Typography.Text>
          )}
        </>,
      ]);
    return linhas.length ? linhas : [["", "—"]];
  };
}

function Detalhe({ h }: { h: Historico }) {
  const t = useT();
  const linhas = useLinhasDetalhe()(h);
  const cabeca = (
    <>
      {dayjs(h.data_registo).format("DD/MM/YYYY HH:mm")} · {h.utilizador ?? "—"}
      {h.prioritario && (
        <Tag color="red" style={{ marginLeft: 8 }}>
          ! {t("web.registo.priority")}
        </Tag>
      )}
    </>
  );
  if (useIsMobile())
    return (
      <List header={cabeca} style={{ "--padding-left": "0", "--padding-right": "0" } as React.CSSProperties}>
        {linhas.map(([titulo, corpo], i) => (
          <List.Item key={i} description={titulo}>
            {corpo}
          </List.Item>
        ))}
      </List>
    );
  return (
    <Descriptions size="small" bordered column={1} title={<span style={{ fontWeight: 400, fontSize: 13 }}>{cabeca}</span>}>
      {linhas.map(([titulo, corpo], i) => (
        <Descriptions.Item key={i} label={titulo}>
          {corpo}
        </Descriptions.Item>
      ))}
    </Descriptions>
  );
}

/** Resumo numa linha (lista do telemóvel e "último registo"). */
function useResumoLinha() {
  const t = useT();
  const resumo = useResumo();
  const textoIns = useTextoInseminacao();
  const textoTr = useTextoTransferencia();
  return (h: Historico) =>
    h.tratamento
      ? `${t("web.task.tratamento")}: ${[h.tratamento.texto, h.tratamento.observacoes].filter(Boolean).join(" · ")}`
      : h.transferencia
      ? `${t("web.task.transferencia_embriao")}: ${textoTr(h.transferencia)}`
      : h.inseminacao
      ? `${t(h.inseminacao.embriao_mae ? "web.embryo.tag" : "web.task.inseminar")}: ${textoIns(h.inseminacao)}`
      : h.antigo
      ? h.texto || "—"
      : (["OE", "OD", "UT", "CER", "TX", "OVU", "DG"] as Ficha[])
          .map((f) => resumo(h.dados, f) && `${f}: ${resumo(h.dados, f)}`)
          .filter(Boolean)
          .join(" · ") || t("web.common.none");
}

/** O que se gravou nesta égua sem rede e ainda está no aparelho por enviar. */
function PorEnviar({ animalId }: { animalId: number }) {
  const t = useT();
  const isMobile = useIsMobile();
  const { fila } = useOffline();
  const meus = fila.filter((i) => i.caminho.startsWith(`/animais/${animalId}/`));
  if (!meus.length) return null;
  const linhas = meus.map((i) => `${dayjs(i.criadoEm).format("DD/MM HH:mm")} · ${t(i.rotulo)}${i.erro ? ` — ${t(i.erro.code, i.erro.params)}` : ""}`);
  if (isMobile)
    return (
      <div style={{ background: "#fffbe6", padding: "8px 12px", fontSize: 13 }}>
        <b>{t("web.offline.pending_here", { n: meus.length })}</b>
        {linhas.map((l) => (
          <div key={l}>{l}</div>
        ))}
      </div>
    );
  return (
    <Alert
      type="warning"
      showIcon
      title={t("web.offline.pending_here", { n: meus.length })}
      description={linhas.map((l) => (
        <div key={l}>{l}</div>
      ))}
    />
  );
}

// ── Diário clínico ──────────────────────────────────────────────────────────

/** Houve ovulação neste exame (OV num folículo, ou o antigo OVU "sim")? */
const ovulou = (d: Dados) =>
  [d.OE, d.OD].some((o) => o?.foliculos.some((f) => f.achados.includes("OV"))) || d.OVU?.ovulacao === "sim";

export function RegistoClinico({
  animal,
  onConsulta,
}: {
  animal: Animal;
  /** Consulta gravada: abre a próxima consulta; `voltar` reabre esta consulta para corrigir. */
  onConsulta?: (ovulacao: string | null, voltar?: () => void) => void;
}) {
  const t = useT();
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const user = useUser();
  const queryClient = useQueryClient();
  const notifyError = useNotifyError();
  const resumo = useResumo();
  const resumoLinha = useResumoLinha();
  const textoInseminacao = useTextoInseminacao();
  const textoTr = useTextoTransferencia();
  // "Ver todos": o historial inteiro em vez dos últimos.
  const [todos, setTodos] = useState(false);
  const q = useQuery({
    queryKey: ["animal", animal.id, "registos", todos],
    queryFn: () => api<Resposta>(`/animais/${animal.id}/registos${todos ? "?todos=true" : ""}`),
  });
  // null = lista do diário; Novo = ecrã do registo (novo ou a corrigir).
  const [novo, setNovo] = useState<Novo | null>(null);
  const [aberto, setAberto] = useState<Ficha | null>(null);
  // INS: pergunta "fresco ou congelado?".
  const [semen, setSemen] = useState(false);
  // Receptora: inovulação com um embrião congelado (em vez de inseminar).
  const [ino, setIno] = useState(false);
  const [detalhe, setDetalhe] = useState<Historico | null>(null);
  const [ultimoAberto, setUltimoAberto] = useState(false);
  // A consulta acabada de gravar, reaberta pelo "Voltar à consulta" da próxima consulta.
  const [reaberta, setReaberta] = useState<number | null>(null);

  const invalidar = () => {
    for (const k of [["animal", animal.id], ["trabalho"], ["dashboard"]]) queryClient.invalidateQueries({ queryKey: k });
  };
  const gravar = useMutation({
    mutationFn: ({ n, confirmarPg }: { n: Novo; confirmarPg: boolean }) => {
      const corpo = { data_registo: n.data, dados: n.dados, prioritario: n.prioritario, confirmar_pg: confirmarPg };
      return n.id
        ? api(`/animais/${animal.id}/registos/${n.id}`, "PUT", corpo)
        : api<{ tarefas_concluidas: number; tarefas_criadas: number; resultado: string | null; dg_mesmo_dia: boolean }>(
            `/animais/${animal.id}/registos`,
            "POST",
            corpo,
          );
    },
    onSuccess: invalidar,
  });
  const apagar = useMutation({ mutationFn: (id: number) => api(`/animais/${animal.id}/registos/${id}`, "DELETE"), onSuccess: invalidar });

  if (!q.data)
    return isMobile ? (
      <div style={{ textAlign: "center", padding: 32 }}>
        <DotLoading color="primary" />
      </div>
    ) : (
      <Spin style={{ display: "block", padding: 32 }} />
    );
  const r = q.data;
  const identificacao =
    [r.cliente, r.local, r.garanhao && `${t("web.animal.col.stallion")} ${r.garanhao}`].filter(Boolean).join(" · ") || "—";
  const abrirNovo = () => {
    setUltimoAberto(false);
    setNovo({ data: dayjs().format("YYYY-MM-DDTHH:mm:ss"), dados: {}, prioritario: false });
  };
  const corrigir = (h: Historico) => {
    setUltimoAberto(false);
    setNovo({ id: h.id, data: h.data_registo, dados: h.dados, prioritario: h.prioritario });
    setDetalhe(null);
  };
  const perguntarApagar = (h: Historico) => {
    const fazer = async () => {
      try {
        await apagar.mutateAsync(h.id);
        notifySuccess(t("web.animal.record_deleted"));
        setDetalhe(null);
      } catch (err) {
        notifyError(err);
      }
    };
    const texto = t("web.animal.delete_record", { data: dayjs(h.data_registo).format("DD/MM/YYYY") });
    if (isMobile)
      void Dialog.confirm({
        content: texto,
        confirmText: <span style={{ color: "var(--adm-color-danger)" }}>{t("btn.delete")}</span>,
        cancelText: t("web.common.cancel"),
        onConfirm: fazer,
      });
    else confirmar({ titulo: t("btn.delete"), texto, ok: t("btn.delete"), cancelar: t("web.common.cancel"), perigo: true, onOk: fazer });
  };

  // ── 1) Diário clínico: últimos 5 em resumo + "Novo registo" ──
  if (!novo) {
    const ultimos = todos ? r.historico : r.historico.slice(0, 5);
    const verTodos = todos ? t("web.registo.show_less") : t("web.registo.show_all");
    // Sem estadia aberta não há registo: leva logo à entrada (não fica num beco).
    // Abre a entrada já com esta égua e o dono escolhidos.
    const criarEstadia = () =>
      navigate(
        `/estadias/internadas?${new URLSearchParams({
          nova: "1",
          animal: String(animal.id),
          nome: animal.nome,
          animal_tipo: animal.tipo,
          dono: String(animal.dono_id ?? ""),
          proprietario: animal.proprietario ?? "",
        })}`,
      );
    const semEstadia = (
      <Alert
        type="warning"
        showIcon
        title={t("web.animal.error.no_active_stay")}
        action={
          <Button size="small" onClick={criarEstadia}>
            {t("web.stays.new")}
          </Button>
        }
      />
    );

    if (isMobile)
      return (
        <>
          <List>
            <List.Item>
              <span style={{ fontSize: 13, color: "#666" }}>{identificacao}</span>
            </List.Item>
          </List>
          <PorEnviar animalId={animal.id} />
          <Cabecalho>{todos ? t("web.registo.all_records") : t("web.registo.last_n", { n: 5 })}</Cabecalho>
          <List>
            {!ultimos.length ? (
              <List.Item>
                <span style={{ color: "#999" }}>{t("web.animal.no_records")}</span>
              </List.Item>
            ) : (
              ultimos.map((h) => (
                <List.Item
                  key={chaveHistorico(h)}
                  onClick={() => setDetalhe(h)}
                  description={resumoLinha(h)}
                  extra={<span style={{ fontSize: 12 }}>{h.utilizador ?? "—"}</span>}
                >
                  {dayjs(h.data_registo).format("DD/MM HH:mm")}
                  {h.prioritario && <span style={{ color: "var(--adm-color-danger)" }}> !</span>}
                </List.Item>
              ))
            )}
            <List.Item onClick={() => setTodos(!todos)} style={{ color: "var(--adm-color-primary)" }}>
              {verTodos}
            </List.Item>
          </List>
          <div style={{ padding: 12 }}>
            {r.estadia_ativa ? (
              <MButton block color="primary" onClick={abrirNovo}>
                + {t("web.registo.new_button")}
              </MButton>
            ) : (
              <>
                <div style={{ color: "var(--adm-color-warning)", fontSize: 13, marginBottom: 8 }}>{t("web.animal.error.no_active_stay")}</div>
                <MButton block onClick={criarEstadia}>
                  {t("web.stays.new")}
                </MButton>
              </>
            )}
          </div>
          <Popup
            visible={detalhe !== null}
            onMaskClick={() => setDetalhe(null)}
            onClose={() => setDetalhe(null)}
            showCloseButton
            bodyStyle={{ borderTopLeftRadius: 8, borderTopRightRadius: 8, padding: "12px 16px", maxHeight: "85dvh", overflowY: "auto" }}
          >
            {detalhe && (
              <>
                <Detalhe h={detalhe} />
                {!detalhe.antigo && !soLeitura(detalhe) && (
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <MButton style={{ flex: 1 }} color="danger" fill="outline" onClick={() => perguntarApagar(detalhe)}>
                      {t("btn.delete")}
                    </MButton>
                    <MButton style={{ flex: 1 }} color="primary" onClick={() => corrigir(detalhe)}>
                      {t("web.registo.correct")}
                    </MButton>
                  </div>
                )}
              </>
            )}
          </Popup>
        </>
      );

    const textoIns = textoInseminacao;
    const coluna = (f: Ficha) => ({
      title: f,
      key: f,
      onCell: (h: Historico) => (soLeitura(h) ? { colSpan: f === "OE" ? 7 : 0 } : h.antigo ? { colSpan: f === "OE" ? 6 : 0 } : {}),
      render: (_: unknown, h: Historico) =>
        h.tratamento ? (
          <>
            <Tag color="gold">{t("web.task.tratamento")}</Tag>
            {[h.tratamento.texto, h.tratamento.observacoes].filter(Boolean).join(" · ")}
          </>
        ) : h.transferencia ? (
          <>
            <Tag color="purple">{t("web.task.transferencia_embriao")}</Tag>
            {textoTr(h.transferencia)}
          </>
        ) : h.inseminacao ? (
          <>
            <Tag color="magenta">{t(h.inseminacao.embriao_mae ? "web.embryo.tag" : "web.task.inseminar")}</Tag>
            {textoIns(h.inseminacao)}
          </>
        ) : h.antigo ? (
          <>
            <Tag>{t("web.registo.old")}</Tag>
            {h.texto || "—"}
          </>
        ) : (
          resumo(h.dados, f) || "—"
        ),
    });
    return (
      <Flex vertical gap={12}>
        <PorEnviar animalId={animal.id} />
        <Flex justify="space-between" align="center" gap={12} wrap>
          <Typography.Text type="secondary">{identificacao}</Typography.Text>
          {r.estadia_ativa ? (
            <Button type="primary" icon={<PlusOutlined />} onClick={abrirNovo}>
              {t("web.registo.new_button")}
            </Button>
          ) : (
            semEstadia
          )}
        </Flex>
        <Table<Historico>
          size="small"
          bordered
          title={() => (
            <Flex justify="space-between">
              {todos ? t("web.registo.all_records") : t("web.registo.last_n", { n: 5 })}
              <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setTodos(!todos)}>
                {verTodos}
              </Button>
            </Flex>
          )}
          rowKey={chaveHistorico}
          dataSource={ultimos}
          pagination={false}
          locale={{ emptyText: t("web.animal.no_records") }}
          onRow={(h) => ({ onClick: () => setDetalhe(h), style: { cursor: "pointer" } })}
          columns={[
            {
              title: t("web.animal.col.date"),
              key: "data",
              width: 110,
              render: (_, h) => (
                <>
                  {dayjs(h.data_registo).format("DD/MM HH:mm")}
                  {h.prioritario && <Typography.Text type="danger"> !</Typography.Text>}
                </>
              ),
            },
            coluna("OE"),
            coluna("OD"),
            coluna("UT"),
            coluna("CER"),
            coluna("OVU"),
            coluna("DG"),
            coluna("TX"),
            { title: t("web.registo.user"), dataIndex: "utilizador", width: 110, render: (v) => v ?? "—" },
          ]}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("web.registo.tap_to_see")}
        </Typography.Text>
        <Modal
          open={detalhe !== null}
          onCancel={() => setDetalhe(null)}
          title={t("web.registo.detail")}
          width={560}
          footer={
            detalhe && !detalhe.antigo && !soLeitura(detalhe) ? (
              <Space>
                <Button danger onClick={() => perguntarApagar(detalhe)}>
                  {t("btn.delete")}
                </Button>
                <Button type="primary" onClick={() => corrigir(detalhe)}>
                  {t("web.registo.correct")}
                </Button>
              </Space>
            ) : null
          }
        >
          {detalhe && <Detalhe h={detalhe} />}
        </Modal>
      </Flex>
    );
  }

  // ── 2) Novo registo (ou correção): último registo em cima + desenho ──
  const dados = novo.dados;
  const temAlgo = !!(dados.OE || dados.OD || dados.UT || dados.CER || dados.TX || dados.OVU || dados.DG);
  const guardarParte = (f: Ficha, v: unknown) => {
    setNovo((n) => n && { ...n, dados: { ...n.dados, [f]: v } });
    setAberto(null);
  };
  /** PG numa égua gestante/inseminada: pergunta antes de gravar. */
  const perguntarPg = (texto: string) =>
    new Promise<boolean>((resolve) => {
      if (isMobile)
        void Dialog.confirm({
          content: texto,
          confirmText: t("web.registo.confirm_pg_ok"),
          cancelText: t("web.common.cancel"),
          onConfirm: () => resolve(true),
          onCancel: () => resolve(false),
        });
      else
        confirmar({
          titulo: "PG",
          texto,
          ok: t("web.registo.confirm_pg_ok"),
          cancelar: t("web.common.cancel"),
          perigo: true,
          onOk: () => resolve(true),
          onCancel: () => resolve(false),
        });
    });
  const submeter = async (confirmarPg = false): Promise<void> => {
    try {
      const res = await gravar.mutateAsync({ n: novo, confirmarPg });
      // "Voltar à consulta": reabre esta consulta (já gravada) para corrigir.
      const voltar = (id: unknown) =>
        typeof id === "number"
          ? () => {
              setReaberta(id);
              setNovo({ ...novo, id });
            }
          : undefined;
      if (novo.id) {
        notifySuccess(t("web.animal.record_updated"));
        // Corrigida depois do "Voltar à consulta": a próxima consulta volta a abrir.
        if (novo.id === reaberta) {
          setReaberta(null);
          onConsulta?.(null, voltar(novo.id));
        }
      } else {
        const x = res as { id?: number; tarefas_concluidas: number; tarefas_criadas: number; resultado: string | null; dg_mesmo_dia: boolean };
        notifySuccess(
          [
            t("web.animal.record_saved"),
            x.tarefas_concluidas > 0 && t("web.registo.tasks_done", { n: x.tarefas_concluidas, count: x.tarefas_concluidas }),
            x.tarefas_criadas > 0 && t("web.registo.tasks_created", { n: x.tarefas_criadas, count: x.tarefas_criadas }),
            x.resultado === "registado" && t("web.registo.dg_saved"),
            x.resultado === "sem_inseminacao" && t("web.registo.dg_no_insemination"),
          ]
            .filter(Boolean)
            .join(" "),
        );
        if (x.dg_mesmo_dia) notifyWarning(t("web.registo.dg_same_day"));
        // Consulta gravada: marca-se já a próxima (obrigatório). Com ovulação,
        // primeiro pergunta-se o passo seguinte (diagnóstico, transferência, sem efeito).
        // Na receptora a OV é só o D0 (sem o quadro das dadoras).
        onConsulta?.(ovulou(novo.dados) && animal.tipo !== "receptora" ? dayjs(novo.data).format("YYYY-MM-DD") : null, voltar(x.id));
      }
      setNovo(null);
    } catch (err) {
      if (err instanceof ApiError && err.code.startsWith("web.registo.confirm_pg_")) {
        if (await perguntarPg(t(err.code, err.params))) return submeter(true);
        return;
      }
      notifyError(err);
    }
  };
  const ficha =
    aberto === "OE" || aberto === "OD" ? (
      <FichaOvario key={aberto} atual={dados[aberto]} onGuardar={(v) => guardarParte(aberto, v)} />
    ) : aberto === "UT" ? (
      <FichaUtero atual={dados.UT} onGuardar={(v) => guardarParte("UT", v)} />
    ) : aberto === "CER" ? (
      <FichaCervix atual={dados.CER} onGuardar={(v) => guardarParte("CER", v)} />
    ) : aberto === "TX" ? (
      <FichaTX r={r} atual={dados.TX} onGuardar={(v) => guardarParte("TX", v)} />
    ) : aberto === "OVU" ? (
      <FichaOVU atual={dados.OVU} onGuardar={(v) => guardarParte("OVU", v)} />
    ) : aberto === "DG" ? (
      <FichaDG atual={dados.DG} onGuardar={(v) => guardarParte("DG", v)} />
    ) : null;
  // Ao corrigir, o "último registo" de referência é o anterior a este.
  const exames = r.historico.filter((h) => !soLeitura(h));
  const referencia = novo.id ? exames.find((h) => h.antigo || h.id !== novo.id) : exames[0];
  const titulo = novo.id ? t("web.registo.editing") : t("web.registo.new_button");
  // [rótulo, ação, já preenchido, obrigatório hoje (tarefa D+1 / DG por fazer)]
  const pedeHoje = !novo.id;
  // A ovulação marca-se com OV no ovário (o antigo OVU só aparece ao corrigir
  // um registo que o tinha). INS pergunta se o sémen é fresco ou congelado.
  const acoes: [string, () => void, boolean, boolean][] = [
    ...(animal.tipo === "egua" ? [["INS", () => setSemen(true), false, false] as [string, () => void, boolean, boolean]] : []),
    ...(animal.tipo === "receptora" ? [["INO", () => setIno(true), false, false] as [string, () => void, boolean, boolean]] : []),
    ...(dados.OVU ? [["OVU", () => setAberto("OVU"), true, false] as [string, () => void, boolean, boolean]] : []),
    ["DG", () => setAberto("DG"), !!dados.DG, pedeHoje && r.pede.dg],
    ["TX", () => setAberto("TX"), !!dados.TX, false],
    ["!", () => setNovo({ ...novo, prioritario: !novo.prioritario }), novo.prioritario, false],
  ];
  // Tarefa D+1 (verificar ovulação): responde-se com os ovários.
  // Com DG positivo já não é preciso ver os ovários.
  const faltaOvarios = pedeHoje && r.pede.ovulacao && dados.DG !== "Positivo" && !dados.OE && !dados.OD && !dados.OVU;
  const faltaHoje = [
    ...(faltaOvarios ? ["OE/OD"] : []),
    ...acoes.filter(([, , ativo, obrigatorio]) => obrigatorio && !ativo).map(([rotulo]) => rotulo),
  ];
  const ajudaBotoes = t(animal.tipo === "egua" ? "web.registo.buttons_help" : "web.registo.buttons_help_recipient");
  const extras = (
    <>
      {animal.tipo === "egua" && <EscolherSemen eguaId={animal.id} aberto={semen} onClose={() => setSemen(false)} />}
      {animal.tipo === "receptora" && <Inovulacao receptoraId={animal.id} nome={animal.nome} aberto={ino} onClose={() => setIno(false)} />}
      {faltaHoje.length > 0 && (
        <Typography.Text type="danger">{t("web.registo.required_today", { o: faltaHoje.join(", ") })}</Typography.Text>
      )}
      {novo.prioritario && <Typography.Text type="danger">! {t("web.registo.priority_help")}</Typography.Text>}
      {dados.OVU && <div>OVU: {resumo(dados, "OVU")}</div>}
      {dados.DG && <div>DG: {resumo(dados, "DG")}</div>}
      {dados.TX && <div>TX: {resumo(dados, "TX") || "—"}</div>}
    </>
  );

  if (isMobile)
    return (
      <>
        <List>
          <List.Item
            onClick={() => setNovo(null)}
            arrowIcon={false}
            prefix={<span style={{ color: "var(--adm-color-primary)" }}>‹</span>}
            extra={<b>{titulo}</b>}
          >
            <span style={{ color: "var(--adm-color-primary)", fontSize: 14 }}>{t("web.registo.back")}</span>
          </List.Item>
        </List>
        {referencia && (
          <>
            <Cabecalho>{t("web.registo.last_record")}</Cabecalho>
            {ultimoAberto ? (
              <div style={{ background: "#fff", padding: "0 12px 8px" }}>
                <Detalhe h={referencia} />
                <MButton size="mini" fill="none" color="primary" onClick={() => setUltimoAberto(false)}>
                  {t("web.registo.show_less")}
                </MButton>
              </div>
            ) : (
              <List>
                <List.Item
                  onClick={() => setUltimoAberto(true)}
                  description={resumoLinha(referencia)}
                  extra={<span style={{ fontSize: 12 }}>{t("web.registo.show_all")}</span>}
                >
                  {dayjs(referencia.data_registo).format("DD/MM HH:mm")} · {referencia.utilizador ?? "—"}
                </List.Item>
              </List>
            )}
          </>
        )}
        <Cabecalho>{t("web.registo.new_hint")}</Cabecalho>
        <div style={{ background: "#fff", padding: "8px 12px 12px" }}>
          <Flex justify="space-between" align="center" style={{ fontSize: 12, color: "#999" }}>
            <span>{t("web.registo.by", { name: user.nome || user.username })}</span>
            <DataHora futuro={false} valor={novo.data} onChange={(d) => setNovo({ ...novo, data: d })} />
          </Flex>
          <Desenho dados={dados} onTocar={setAberto} />
          <div style={{ display: "flex", gap: 8 }}>
            {acoes.map(([rotulo, onClick, ativo, obrigatorio]) => (
              <MButton
                key={rotulo}
                style={{ flex: 1 }}
                color={obrigatorio && !ativo ? "danger" : "primary"}
                fill={ativo ? "solid" : "outline"}
                onClick={onClick}
              >
                {rotulo}
              </MButton>
            ))}
          </div>
          <div style={{ fontSize: 11, color: "#999", marginTop: 6 }}>{ajudaBotoes}</div>
          <div style={{ fontSize: 12, marginTop: 6 }}>{extras}</div>
        </div>
        {/* Preso ao fundo (como em "Adicionar lote"): nunca fica tapado nem foge. */}
        <div
          style={{
            position: "sticky",
            bottom: 0,
            display: "flex",
            gap: 8,
            padding: 12,
            background: "#f5f5f5",
            borderTop: "1px solid #eee",
            zIndex: 2,
          }}
        >
          <MButton onClick={() => setNovo(null)}>{t("web.common.cancel")}</MButton>
          <MButton
            style={{ flex: 1 }}
            color="primary"
            disabled={!temAlgo || faltaHoje.length > 0}
            loading={gravar.isPending}
            onClick={() => submeter()}
          >
            {novo.id ? t("btn.save_changes") : t("web.registo.save")}
          </MButton>
        </div>
        <Popup
          visible={aberto !== null}
          onMaskClick={() => setAberto(null)}
          destroyOnClose
          showCloseButton
          onClose={() => setAberto(null)}
          bodyStyle={{ borderTopLeftRadius: 8, borderTopRightRadius: 8, padding: "12px 16px", maxHeight: "88dvh", overflowY: "auto" }}
        >
          {aberto && <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 10 }}>{t(`web.registo.part.${aberto}`)}</div>}
          {ficha}
        </Popup>
      </>
    );

  return (
    <Flex vertical gap={12}>
      <Flex justify="space-between" align="center" gap={12} wrap>
        <Space>
          <Button size="small" onClick={() => setNovo(null)}>
            ‹ {t("web.registo.back")}
          </Button>
          <Typography.Text type="secondary">{identificacao}</Typography.Text>
        </Space>
      </Flex>

      {referencia && (
        <Card
          size="small"
          title={t("web.registo.last_record")}
          extra={
            <Button type="link" size="small" onClick={() => setUltimoAberto((v) => !v)}>
              {ultimoAberto ? t("web.registo.show_less") : t("web.registo.show_all")}
            </Button>
          }
        >
          {ultimoAberto ? (
            <Detalhe h={referencia} />
          ) : (
            <Typography.Text>
              <b>{dayjs(referencia.data_registo).format("DD/MM HH:mm")}</b> · {resumoLinha(referencia)}{" "}
              <Typography.Text type="secondary">· {referencia.utilizador ?? "—"}</Typography.Text>
            </Typography.Text>
          )}
        </Card>
      )}

      <Card
        size="small"
        title={titulo}
        extra={<DataHora futuro={false} valor={novo.data} onChange={(d) => setNovo({ ...novo, data: d })} />}
      >
        <Row gutter={24}>
          <Col xs={24} md={12}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t("web.registo.new_hint")}
            </Typography.Text>
            <Desenho dados={dados} onTocar={setAberto} />
          </Col>
          <Col xs={24} md={12}>
            <Flex vertical gap={8}>
              <Space wrap>
                {acoes.map(([rotulo, onClick, ativo, obrigatorio]) => (
                  <Button
                    key={rotulo}
                    type={ativo ? "primary" : "default"}
                    danger={obrigatorio && !ativo}
                    onClick={onClick}
                    style={{ minWidth: 56 }}
                  >
                    {rotulo}
                  </Button>
                ))}
              </Space>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {ajudaBotoes}
              </Typography.Text>
              {/* Guardar logo a seguir aos botões: não muda de sítio quando
                  aparece o resumo de OVU/DG/TX por baixo. */}
              <Space>
                <Button onClick={() => setNovo(null)}>{t("web.common.cancel")}</Button>
                <Button type="primary" disabled={!temAlgo || faltaHoje.length > 0} loading={gravar.isPending} onClick={() => submeter()}>
                  {novo.id ? t("btn.save_changes") : t("web.registo.save")}
                </Button>
              </Space>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("web.registo.by", { name: user.nome || user.username })}
              </Typography.Text>
              <div>{extras}</div>
            </Flex>
          </Col>
        </Row>
      </Card>

      <Drawer
        open={aberto !== null}
        onClose={() => setAberto(null)}
        title={aberto ? t(`web.registo.part.${aberto}`) : ""}
        size={420}
        destroyOnHidden
      >
        {ficha}
      </Drawer>
    </Flex>
  );
}
