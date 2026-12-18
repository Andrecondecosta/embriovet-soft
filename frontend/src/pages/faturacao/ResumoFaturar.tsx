import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dayjs, { type Dayjs } from "dayjs";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Flex,
  Input,
  Modal,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import { FilePdfOutlined } from "@ant-design/icons";
import {
  Button as MButton,
  Checkbox as MCheckbox,
  Dialog,
  Input as MInput,
  List,
  TextArea,
} from "antd-mobile";

import { ApiError } from "../../api/client";
import { useT } from "../../i18n/I18n";
import { useBrand } from "../../components/Brand";
import { useUser } from "../../components/User";
import { useIsMobile } from "../../components/responsive";
import {
  confirmar,
  notifySuccess,
  useNotifyError,
} from "../../components/errors";
import { DataCampo, FolhaEcraInteiro } from "../../components/mobile";
import { dataCurta } from "../../components/csv";
import {
  numerosUsados,
  useFaturar,
  usePorFaturar,
  useResumo,
  type DonoFat,
  type Movimento,
  type PorFaturar,
} from "./api";
import { agruparPorGaranhao, garanhaoDe, type Troco } from "./porGaranhao";
import { FORMATO_DATA } from "../../components/datas";

const ISO = "YYYY-MM-DD";

/** Linha do resumo: com as datas ajustadas e a linha original (os limites). */
type LinhaResumo = PorFaturar & { k: string; original: PorFaturar };
const chaveLinha = (l: PorFaturar) => `${l.tipo}-${l.ref_id}-${l.inicio}`;

/** Linha que começa no dia de entrada na app de um lote nunca faturado. */
const primeiraDoLote = (l: PorFaturar) =>
  l.tipo === "armazenamento" &&
  !!l.pode_mudar_inicio &&
  l.inicio === l.entrada_app;
/** Linha (já ajustada ao período) que começa antes da entrada na app. */
const antesDaEntrada = (l: PorFaturar) =>
  l.tipo === "armazenamento" && !!l.entrada_app && l.inicio < l.entrada_app;
/** Data de produção em "AAAA-MM-DD" (na base é texto livre). */
const diaProducao = (v?: string | null): string | null => {
  const x = (v ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(x)) return x.slice(0, 10);
  const m = x.match(/^(\d{2})[/-](\d{2})[/-](\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const nDias = (l: { inicio: string; fim: string }) =>
  dayjs(l.fim).diff(dayjs(l.inicio), "day") + 1;

/** Sémen: só os totais por garanhão (os lotes juntos), como na tabela do "Por faturar". */
const soSemen = (linhas: PorFaturar[]) => linhas.length > 0 && linhas.every((l) => l.tipo === "armazenamento");
/** Só deslocações (km num dia): colunas Data e Km, sem palhetas. */
const soKm = (linhas: PorFaturar[]) => linhas.length > 0 && linhas.every((l) => l.tipo === "deslocacao");
type FilaSemen = Troco & { garanhao: string; i: number; n: number };
function filasSemen(linhas: PorFaturar[]): FilaSemen[] {
  return agruparPorGaranhao(linhas)
    .sort((a, b) => a.garanhao.localeCompare(b.garanhao))
    .flatMap((g) => g.trocos.map((tr, i) => ({ ...tr, garanhao: g.garanhao, i, n: g.trocos.length })));
}
const quantidade = (linhas: PorFaturar[]) => linhas.reduce((s, l) => s + l.quantidade, 0);
const textoDiferenca = (d: number | null) => (d ? `${d > 0 ? "+" : "−"}${Math.abs(d)}` : "—");

interface Grupo {
  chave: string;
  dono_id: number | null;
  nome: string;
  linhas: LinhaResumo[];
  movimentos: { lote: string; m: Movimento }[];
  dias: number;
  ds: number;
}

function useTextosResumo() {
  const t = useT();
  return {
    mov: (m: Movimento) =>
      `${dataCurta(m.data)}: ${t("web.billing.mov.out", { count: m.quantidade })} — ${t(`web.billing.mov.${m.tipo}`, { detalhe: m.detalhe ?? "—" })}`,
    dias: (l: { inicio: string; fim: string; tipo?: string; quantidade?: number }) =>
      l.tipo === "deslocacao" ? `${l.quantidade} km` : t("web.billing.days", { count: nDias(l) }),
    // Deslocações: uma volta é num dia (a data, não um período).
    periodo: (l: { inicio: string; fim: string; tipo?: string }) =>
      l.tipo === "deslocacao" && l.inicio === l.fim ? dataCurta(l.inicio) : `${dataCurta(l.inicio)} – ${dataCurta(l.fim)}`,
    /** Títulos: nas deslocações "Data" e "Km" (sem palhetas). */
    cabecalhos: (km: boolean) =>
      km
        ? [t("web.billing.col.description"), t("web.billing.col.date"), t("web.billing.col.km")]
        : [t("web.billing.col.what"), t("web.billing.col.period"), t("web.billing.col.straws"), t("web.billing.col.days")],
    palhetas: (l: PorFaturar) =>
      l.tipo === "armazenamento" && l.palhetas != null
        ? t("web.billing.straws", { count: l.palhetas })
        : "",
    tipo: (l: PorFaturar) => t(`web.billing.type.${l.tipo}`),
    morada: (d?: DonoFat) =>
      d
        ? [d.morada, [d.codigo_postal, d.cidade].filter(Boolean).join(" ")]
            .filter(Boolean)
            .join(", ")
        : "",
  };
}

/** Antes de marcar como faturado: o que vai ser faturado, por proprietário
 *  (uma fatura cada), com o porquê de cada mudança de palhetas, em PDF se
 *  se quiser. Só depois se escreve o número de cada fatura. */
export function ResumoFaturar({
  aberto,
  linhas: selecionadas,
  onClose,
}: {
  aberto: boolean;
  linhas: PorFaturar[];
  onClose: (feito: boolean) => void;
}) {
  const t = useT();
  const isMobile = useIsMobile();
  const tx = useTextosResumo();
  const faturar = useFaturar();
  const notifyError = useNotifyError();
  const [numeros, setNumeros] = useState<Record<string, string>>({});
  const [data, setData] = useState<Dayjs>(dayjs());
  const [obs, setObs] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [imprimir, setImprimir] = useState(false);
  // Deslocações: pôr ou não o que se fez em cada cliente na folha.
  const [comDetalhe, setComDetalhe] = useState(false);
  const temDetalhe = selecionadas.some((l) => l.tipo === "deslocacao");
  const detalhe = (l: PorFaturar) =>
    comDetalhe && l.detalhe?.length ? (
      <div style={{ fontSize: 12, color: "#666", marginTop: 2 }}>{l.detalhe.join(" · ")}</div>
    ) : null;
  // "Só ver": vê o resumo e tira o PDF, mas não marca como faturado.
  const podeEditar = useUser().acesso_faturacao === "editar";

  // Período a faturar: começa pelo das linhas escolhidas e pode encurtar-se
  // (ex.: faturar só até ao fim do mês passado). O resto fica por faturar.
  const limites = useMemo<[Dayjs, Dayjs] | null>(() => {
    if (!selecionadas.length) return null;
    const ini = selecionadas.reduce(
      (m, l) => (l.inicio < m ? l.inicio : m),
      selecionadas[0].inicio,
    );
    const fim = selecionadas.reduce(
      (m, l) => (l.fim > m ? l.fim : m),
      selecionadas[0].fim,
    );
    return [dayjs(ini), dayjs(fim)];
  }, [selecionadas]);
  const [periodo, setPeriodo] = useState<[Dayjs, Dayjs] | null>(null);
  const [editar, setEditar] = useState<string | null>(null);
  // Primeira faturação de um lote (nunca faturado): o "De" pode ir para antes
  // da entrada do sémen na app — já estava guardado antes. Só na fatura; o
  // lote não muda. Depois da primeira fatura já não.
  // Sémen: o período do resumo pode ir além das linhas escolhidas — para trás
  // (lotes nunca faturados: antes da entrada na app) e para a frente (ex.: até
  // ao fim do ano, depois de hoje; conta as palhetas que há hoje). Nesse caso
  // pedem-se de novo as linhas desses lotes no período todo, para as palhetas
  // de cada período baterem certo.
  // Aluguer de espaço (sémen ou embriões): o resumo pode ir para a frente.
  const semen = selecionadas.length > 0 && selecionadas.every((l) => l.tipo !== "estadia");
  const nuncaFaturados = useMemo(
    () => new Set(selecionadas.filter((l) => l.tipo === "armazenamento" && l.pode_mudar_inicio).map((l) => l.ref_id)),
    [selecionadas],
  );
  const lotesEscolhidos = useMemo(() => new Set(selecionadas.map((l) => l.ref_id)), [selecionadas]);
  const recuar = !!(periodo && limites && nuncaFaturados.size && periodo[0].isBefore(limites[0], "day"));
  const avancar = !!(semen && periodo && limites && periodo[1].isAfter(limites[1], "day"));
  const alargado = usePorFaturar(
    {
      inicio: recuar ? "1990-01-01" : (limites?.[0].format(ISO) ?? dayjs().format(ISO)),
      fim: (avancar ? periodo![1] : limites?.[1] ?? dayjs()).format(ISO),
      dono_id: null,
      tipo: "armazenamento",
    },
    aberto && (recuar || avancar),
  );
  const base = useMemo<PorFaturar[]>(() => {
    if (!(recuar || avancar) || !alargado.data) return selecionadas;
    return alargado.data.filter((l) => lotesEscolhidos.has(l.ref_id));
  }, [recuar, avancar, alargado.data, selecionadas, lotesEscolhidos]);
  const temPrimeira = base.some(primeiraDoLote) || nuncaFaturados.size > 0;
  // Datas mudadas numa linha só (clicando nas datas dessa linha). Mudar o
  // período geral volta a aplicá-lo a todas.
  const [porLinha, setPorLinha] = useState<Record<string, [string, string]>>(
    {},
  );
  const mudarPeriodo = (p: [Dayjs, Dayjs]) => {
    setPeriodo(p);
    setPorLinha({});
  };
  const linhas = useMemo<LinhaResumo[]>(() => {
    return base.flatMap((l) => {
      const k = chaveLinha(l);
      let inicio = l.inicio;
      let fim = l.fim;
      if (porLinha[k]) [inicio, fim] = porLinha[k];
      else if (periodo) {
        const [de, ate] = [periodo[0].format(ISO), periodo[1].format(ISO)];
        // Antes da entrada na app (primeira fatura), mas nunca antes da produção.
        const prod = diaProducao(l.data_producao);
        inicio =
          primeiraDoLote(l) && de < l.inicio
            ? prod && prod > de && prod < l.inicio
              ? prod
              : de
            : l.inicio > de
              ? l.inicio
              : de;
        fim = l.fim < ate ? l.fim : ate;
      }
      if (inicio > fim) return [];
      const dias = nDias({ inicio, fim });
      return [
        {
          ...l,
          k,
          original: l,
          inicio,
          fim,
          dias,
          quantidade: l.tipo === "armazenamento" ? dias * (l.palhetas ?? 0) : l.tipo === "deslocacao" ? l.quantidade : dias,
        },
      ];
    });
  }, [base, periodo, porLinha]);
  const mudarLinha = (l: LinhaResumo, v: [Dayjs, Dayjs]) =>
    setPorLinha((x) => ({ ...x, [l.k]: [v[0].format(ISO), v[1].format(ISO)] }));
  /** Limites de uma linha: só encurta; na primeira fatura de um lote o início
   *  pode ir para antes da entrada na app. */
  const foraDaLinha = (l: LinhaResumo) => (d: Dayjs) =>
    d.isAfter(dayjs(l.original.fim), "day") ||
    (!primeiraDoLote(l.original) &&
      d.isBefore(dayjs(l.original.inicio), "day"));

  useEffect(() => {
    if (!aberto) return;
    setPeriodo(limites);
    setPorLinha({});
    setEditar(null);
    setNumeros({});
    setData(dayjs());
    setObs("");
    setErro(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberto]);

  const atalhosAte = limites
    ? [
        {
          label: t("web.billing.until_last_month"),
          data: dayjs().subtract(1, "month").endOf("month"),
        },
        {
          label: t("web.billing.until_end_of", { ano: dayjs().year() - 1 }),
          data: dayjs(`${dayjs().year() - 1}-12-31`),
        },
        // Sémen: pode faturar-se já até ao fim deste ano.
        ...(semen ? [{ label: t("web.billing.until_end_of", { ano: dayjs().year() }), data: dayjs().endOf("year") }] : []),
      ]
        .filter(
          (x) =>
            !x.data.isBefore(limites[0], "day") &&
            (semen || x.data.isBefore(limites[1], "day")),
        )
        .map((x) => ({
          label: x.label,
          value: [limites[0], x.data] as [Dayjs, Dayjs],
        }))
    : [];
  const foraDosLimites = (d: Dayjs) =>
    !!limites &&
    // No sémen pode faturar-se para a frente (ex.: até ao fim do ano).
    ((!semen && d.isAfter(limites[1], "day")) ||
      (!temPrimeira && d.isBefore(limites[0], "day")));

  const refs = useMemo(
    () =>
      linhas.map((l) => ({
        tipo: l.tipo,
        ref_id: l.ref_id,
        inicio: l.inicio,
        fim: l.fim,
      })),
    [linhas],
  );
  const donoIds = useMemo(
    () => [
      ...new Set(
        linhas.map((l) => l.dono_id).filter((x): x is number => x != null),
      ),
    ],
    [linhas],
  );
  const q = useResumo(refs, donoIds, aberto);
  const donos = new Map((q.data?.donos ?? []).map((d) => [d.id, d]));

  const grupos = useMemo<Grupo[]>(() => {
    const porDono = new Map<string, Grupo>();
    for (const l of linhas) {
      const chave = String(l.dono_id ?? "sem");
      const g =
        porDono.get(chave) ??
        porDono
          .set(chave, {
            chave,
            dono_id: l.dono_id,
            nome: l.dono_nome ?? t("web.billing.no_owner"),
            linhas: [],
            movimentos: [],
            dias: 0,
            ds: 0,
          })
          .get(chave)!;
      g.linhas.push(l);
      if (l.tipo === "deslocacao") g.dias += Number(l.quantidade);
      else if (l.tipo !== "armazenamento") g.dias += nDias(l);
      else g.ds += nDias(l);
    }
    // Cada saída uma vez (o mesmo lote pode ter vários troços pedidos).
    const vistos = new Set<string>();
    for (const m of q.data?.movimentos ?? []) {
      const k = `${m.ref_id}|${m.data}|${m.tipo}|${m.detalhe}|${m.quantidade}`;
      if (vistos.has(k)) continue;
      vistos.add(k);
      const l = linhas.find(
        (x) => x.tipo === "armazenamento" && x.ref_id === m.ref_id,
      );
      if (l)
        porDono
          .get(String(l.dono_id ?? "sem"))
          ?.movimentos.push({ lote: garanhaoDe(l), m });
    }
    for (const g of porDono.values()) {
      g.linhas.sort(
        (a, b) =>
          a.descricao.localeCompare(b.descricao) ||
          a.inicio.localeCompare(b.inicio),
      );
      g.movimentos.sort(
        (a, b) =>
          a.lote.localeCompare(b.lote) || a.m.data.localeCompare(b.m.data),
      );
    }
    return [...porDono.values()].sort((a, b) => a.nome.localeCompare(b.nome));
  }, [linhas, q.data, t]);

  /** Número repetido (já usado noutro proprietário, ou escrito para dois
   *  nesta janela): normalmente é engano de escrita. Avisa e pergunta. */
  const repetidos = async (): Promise<string[]> => {
    const escritos = grupos
      .map((g) => ({ g, n: (numeros[g.chave] ?? "").trim() }))
      .filter((x) => x.n);
    if (!escritos.length) return [];
    const norm = (n: string) => n.toLowerCase();
    const avisos: string[] = [];
    const vezes = new Map<string, number>();
    for (const { n } of escritos)
      vezes.set(norm(n), (vezes.get(norm(n)) ?? 0) + 1);
    for (const [n, k] of vezes)
      if (k > 1)
        avisos.push(
          t("web.billing.dup_same", {
            numero: escritos.find((x) => norm(x.n) === n)!.n,
          }),
        );
    try {
      for (const u of await numerosUsados(escritos.map((x) => x.n))) {
        const meu = escritos.find((x) => norm(x.n) === norm(u.fatura_numero));
        if (meu && meu.g.dono_id !== u.dono_id)
          avisos.push(
            t("web.billing.dup_used", {
              numero: u.fatura_numero,
              dono: u.dono_nome ?? t("web.billing.no_owner"),
            }),
          );
      }
    } catch {
      // Sem a verificação não se impede a gravação: é só um aviso.
    }
    return avisos;
  };
  const perguntar = (avisos: string[]) =>
    new Promise<boolean>((resolve) => {
      const texto = (
        <>
          {avisos.map((a) => (
            <div key={a}>{a}</div>
          ))}
          <div style={{ marginTop: 8 }}>{t("web.billing.dup_question")}</div>
        </>
      );
      if (isMobile)
        void Dialog.confirm({
          title: t("web.billing.dup_title"),
          content: texto,
          confirmText: t("web.billing.dup_ok"),
          cancelText: t("web.common.cancel"),
          onConfirm: () => resolve(true),
          onCancel: () => resolve(false),
        });
      else
        confirmar({
          titulo: t("web.billing.dup_title"),
          texto,
          ok: t("web.billing.dup_ok"),
          cancelar: t("web.common.cancel"),
          onOk: () => resolve(true),
          onCancel: () => resolve(false),
        });
    });

  const guardar = async () => {
    setErro(null);
    if (!linhas.length) return setErro(t("web.billing.nothing_in_period"));
    if (grupos.some((g) => !numeros[g.chave]?.trim()))
      return setErro(t("web.billing.invoice_each"));
    const avisos = await repetidos();
    if (avisos.length && !(await perguntar(avisos))) return;
    try {
      const r = await faturar.mutateAsync({
        faturas: grupos.map((g) => ({
          dono_id: g.dono_id,
          fatura_numero: numeros[g.chave].trim(),
          fatura_data: data.format(ISO),
          observacoes: obs.trim() || undefined,
          linhas: g.linhas.map((l) => ({
            tipo: l.tipo,
            ref_id: l.ref_id,
            inicio: l.inicio,
            fim: l.fim,
          })),
        })),
      });
      notifySuccess(t("web.billing.marked", { n: r.linhas }));
      onClose(true);
    } catch (err) {
      notifyError(err);
      // Já faturado entretanto: a lista atualiza e escolhe-se de novo.
      if (err instanceof ApiError && err.code === "web.billing.error.changed")
        onClose(true);
    }
  };

  const pdf = () => setImprimir(true);
  const impressao = imprimir && (
    <FolhaImpressao
      grupos={grupos}
      donos={donos}
      comDetalhe={comDetalhe}
      onFim={() => setImprimir(false)}
    />
  );
  const totalTexto = (g: Grupo) =>
    soSemen(g.linhas)
      ? t("web.billing.total_straw_days", { q: quantidade(g.linhas) })
      : (g.linhas.every((l) => l.tipo === "deslocacao") ? t("web.billing.total_km", { km: Math.round(g.dias * 10) / 10 }) : t("web.billing.total_owner", { dias: g.dias + g.ds }));
  const numero = (g: Grupo) => numeros[g.chave] ?? "";
  const mudarNumero = (g: Grupo, v: string) =>
    setNumeros((n) => ({ ...n, [g.chave]: v }));

  if (isMobile)
    return (
      <>
        <FolhaEcraInteiro
          visible={aberto}
          titulo={t("web.billing.review_title")}
          onCancel={() => onClose(false)}
          onOk={podeEditar ? guardar : pdf}
          okText={podeEditar ? t("web.billing.mark") : t("web.billing.pdf")}
          loading={faturar.isPending}
        >
          <div style={{ padding: "8px 12px", color: "#999", fontSize: 13 }}>
            {t("web.billing.review_help")}
          </div>
          {temDetalhe && (
            <div style={{ padding: "0 12px 8px" }}>
              <MCheckbox checked={comDetalhe} onChange={setComDetalhe}>
                {t("web.billing.include_done")}
              </MCheckbox>
            </div>
          )}
          {periodo && limites && (
            <List header={t("web.billing.period_to_bill")}>
              <DataMobile
                titulo={t("web.billing.from")}
                data={periodo[0]}
                min={temPrimeira ? undefined : limites[0]}
                max={periodo[1]}
                onChange={(d) => mudarPeriodo([d, periodo[1]])}
              />
              <DataMobile
                titulo={t("web.billing.until")}
                data={periodo[1]}
                min={periodo[0]}
                max={limites[1]}
                onChange={(d) => mudarPeriodo([periodo[0], d])}
              />
            </List>
          )}
          {grupos.map((g) => (
            <List
              key={g.chave}
              header={
                <div>
                  <b>{g.nome}</b>
                  {donos.get(g.dono_id ?? -1)?.nif && (
                    <span>
                      {" "}
                      ·{" "}
                      {t("web.billing.nif", {
                        nif: donos.get(g.dono_id!)!.nif!,
                      })}
                    </span>
                  )}
                  <div style={{ fontSize: 12 }}>{totalTexto(g)}</div>
                </div>
              }
            >
              {soSemen(g.linhas)
                ? filasSemen(g.linhas).map((f) => (
                    <List.Item
                      key={`${f.garanhao}|${f.inicio}`}
                      description={`${dataCurta(f.inicio)} – ${dataCurta(f.fim)} · ${t("web.billing.days", { count: f.dias })}`}
                      extra={t("web.billing.straw_days", { count: f.quantidade })}
                    >
                      {f.garanhao} · {t("web.billing.straws", { count: f.palhetas })}
                      {f.diferenca ? ` (${textoDiferenca(f.diferenca)})` : ""}
                    </List.Item>
                  ))
                : g.linhas.map((l) => (
                <div key={l.k}>
                  <List.Item
                    description={tx.periodo(l)}
                    extra={[tx.palhetas(l), tx.dias(l)]
                      .filter(Boolean)
                      .join(" · ")}
                    arrow
                    onClick={
                      l.tipo === "estadia" || l.tipo === "armazenamento"
                        ? () => setEditar(editar === l.k ? null : l.k)
                        : undefined
                    }
                  >
                    {l.descricao}
                    {detalhe(l)}
                  </List.Item>
                  {editar === l.k && (
                    <>
                      <DataMobile
                        titulo={t("web.billing.from")}
                        data={dayjs(l.inicio)}
                        min={
                          primeiraDoLote(l.original)
                            ? undefined
                            : dayjs(l.original.inicio)
                        }
                        max={dayjs(l.fim)}
                        onChange={(d) => mudarLinha(l, [d, dayjs(l.fim)])}
                      />
                      <DataMobile
                        titulo={t("web.billing.until")}
                        data={dayjs(l.fim)}
                        min={dayjs(l.inicio)}
                        max={dayjs(l.original.fim)}
                        onChange={(d) => mudarLinha(l, [dayjs(l.inicio), d])}
                      />
                    </>
                  )}
                </div>
              ))}
              {g.movimentos.map(({ lote, m }, i) => (
                <List.Item
                  key={`m${i}`}
                  style={{ fontSize: 12, color: "#888" }}
                >
                  {lote} — {tx.mov(m)}
                </List.Item>
              ))}
              {podeEditar && (
                <List.Item title={t("web.billing.invoice_number")}>
                  <MInput
                    clearable
                    value={numero(g)}
                    onChange={(v) => mudarNumero(g, v)}
                  />
                </List.Item>
              )}
            </List>
          ))}
          {podeEditar && (
            <List>
              <DataMobile
                titulo={t("web.billing.invoice_date")}
                data={data}
                onChange={setData}
              />
              <List.Item title={t("web.billing.notes")}>
                <TextArea
                  value={obs}
                  onChange={setObs}
                  autoSize={{ minRows: 1 }}
                />
              </List.Item>
            </List>
          )}
          {erro && (
            <div style={{ color: "#ff3141", padding: "8px 12px" }}>{erro}</div>
          )}
          <div style={{ padding: 12 }}>
            <MButton block onClick={pdf} disabled={q.isPending}>
              {t("web.billing.pdf")}
            </MButton>
          </div>
        </FolhaEcraInteiro>
        {impressao}
      </>
    );

  return (
    <>
      <Modal
        open={aberto}
        title={t("web.billing.review_title")}
        width={960}
        onCancel={() => onClose(false)}
        destroyOnHidden
        footer={
          <Flex justify="space-between" align="center" wrap gap={8}>
            <Space wrap>
              {podeEditar ? (
                <>
                  <Typography.Text type="secondary">
                    {t("web.billing.invoice_date")}
                  </Typography.Text>
                  <DatePicker
                    format={FORMATO_DATA}
                    allowClear={false}
                    value={data}
                    onChange={(v) => v && setData(v)}
                  />
                </>
              ) : (
                <Typography.Text type="secondary">
                  {t("web.billing.view_only")}
                </Typography.Text>
              )}
            </Space>
            <Space>
              <Button onClick={() => onClose(false)}>
                {t("web.common.cancel")}
              </Button>
              <Button
                icon={<FilePdfOutlined />}
                onClick={pdf}
                disabled={q.isPending}
              >
                {t("web.billing.pdf")}
              </Button>
              {podeEditar && (
                <Button
                  type="primary"
                  loading={faturar.isPending}
                  onClick={guardar}
                >
                  {t("web.billing.mark")}
                </Button>
              )}
            </Space>
          </Flex>
        }
      >
        <Typography.Paragraph type="secondary">
          {t("web.billing.review_help")}
        </Typography.Paragraph>
        {temDetalhe && (
          <Checkbox checked={comDetalhe} onChange={(e) => setComDetalhe(e.target.checked)} style={{ marginBottom: 12 }}>
            {t("web.billing.include_done")}
          </Checkbox>
        )}
        {periodo && (
          <Space wrap style={{ marginBottom: 12 }}>
            <Typography.Text strong>
              {t("web.billing.period_to_bill")}
            </Typography.Text>
            <DatePicker.RangePicker
              format={FORMATO_DATA}
              allowClear={false}
              value={periodo}
              disabledDate={foraDosLimites}
              presets={atalhosAte}
              onChange={(v) => v?.[0] && v[1] && mudarPeriodo([v[0], v[1]])}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t(
                temPrimeira
                  ? "web.billing.period_help_first"
                  : "web.billing.period_help",
              )}
            </Typography.Text>
          </Space>
        )}
        {q.isPending && <Spin style={{ display: "block", margin: 12 }} />}
        <Flex vertical gap={12}>
          {grupos.map((g) => {
            const d = donos.get(g.dono_id ?? -1);
            return (
              <Card
                key={g.chave}
                size="small"
                title={
                  <>
                    {g.nome}
                    {d?.nif && (
                      <Typography.Text type="secondary">
                        {" "}
                        · {t("web.billing.nif", { nif: d.nif })}
                      </Typography.Text>
                    )}
                  </>
                }
                extra={
                  podeEditar && (
                    <Input
                      placeholder={t("web.billing.invoice_number")}
                      value={numero(g)}
                      onChange={(e) => mudarNumero(g, e.target.value)}
                      maxLength={60}
                      status={erro && !numero(g).trim() ? "error" : undefined}
                      style={{ width: 200 }}
                    />
                  )
                }
              >
                {soSemen(g.linhas) ? (
                  <Table<FilaSemen>
                    size="small"
                    pagination={false}
                    rowKey={(f) => `${f.garanhao}|${f.inicio}`}
                    dataSource={filasSemen(g.linhas)}
                    columns={[
                      {
                        title: t("label.garanhao"),
                        onCell: (f) => ({ rowSpan: f.i === 0 ? f.n : 0 }),
                        render: (_, f) => <Typography.Text strong>{f.garanhao}</Typography.Text>,
                      },
                      { title: t("web.billing.col.straws"), align: "right", render: (_, f) => f.palhetas },
                      { title: t("web.billing.col.diff"), align: "right", render: (_, f) => textoDiferenca(f.diferenca) },
                      { title: t("web.billing.col.period"), render: (_, f) => `${dataCurta(f.inicio)} – ${dataCurta(f.fim)}` },
                      { title: t("web.billing.col.days"), align: "right", render: (_, f) => f.dias },
                      { title: t("web.billing.col.straw_days"), align: "right", render: (_, f) => f.quantidade },
                    ]}
                  />
                ) : (
                <Table<LinhaResumo>
                  size="small"
                  pagination={false}
                  rowKey="k"
                  dataSource={g.linhas}
                  columns={[
                    {
                      title: soKm(g.linhas) ? t("web.billing.col.description") : t("web.billing.col.what"),
                      render: (_, l) => (
                        <>
                          <Tag
                            color={
                              l.tipo === "estadia"
                                ? "blue"
                                : l.tipo === "armazenamento"
                                  ? "purple"
                                  : "cyan"
                            }
                          >
                            {tx.tipo(l)}
                          </Tag>
                          {l.descricao}
                          {detalhe(l)}
                          {antesDaEntrada(l) && (
                            <Tag color="blue" style={{ marginLeft: 6 }}>
                              {t("web.billing.before_entry", {
                                data: dataCurta(l.entrada_app!),
                              })}
                            </Tag>
                          )}
                        </>
                      ),
                    },
                    {
                      title: soKm(g.linhas) ? t("web.billing.col.date") : t("web.billing.col.period"),
                      width: 250,
                      render: (_, l) =>
                        l.tipo === "deslocacao" ? (
                          tx.periodo(l)
                        ) : (
                          // Clicar nas datas muda só esta linha.
                          <DatePicker.RangePicker
                            size="small"
                            variant="borderless"
                            format={FORMATO_DATA}
                            allowClear={false}
                            suffixIcon={null}
                            value={[dayjs(l.inicio), dayjs(l.fim)]}
                            disabledDate={foraDaLinha(l)}
                            onChange={(v) =>
                              v?.[0] && v[1] && mudarLinha(l, [v[0], v[1]])
                            }
                            style={{
                              padding: 0,
                              width: 200,
                              ...(porLinha[l.k]
                                ? { background: "#e6f4ff" }
                                : {}),
                            }}
                          />
                        ),
                    },
                    ...(soKm(g.linhas)
                      ? []
                      : [
                          {
                            title: t("web.billing.col.straws"),
                            align: "right" as const,
                            render: (_: unknown, l: LinhaResumo) => tx.palhetas(l),
                          },
                        ]),
                    {
                      title: soKm(g.linhas) ? t("web.billing.col.km") : t("web.billing.col.days"),
                      align: "right",
                      render: (_, l) => tx.dias(l),
                    },
                  ]}
                />
                )}
                {g.movimentos.length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    <Typography.Text strong style={{ fontSize: 12 }}>
                      {t("web.billing.changes")}
                    </Typography.Text>
                    {g.movimentos.map(({ lote, m }, i) => (
                      <div key={i} style={{ fontSize: 12 }}>
                        <Typography.Text type="secondary">
                          {lote} — {tx.mov(m)}
                        </Typography.Text>
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ marginTop: 8, textAlign: "right" }}>
                  <Typography.Text strong>{totalTexto(g)}</Typography.Text>
                </div>
              </Card>
            );
          })}
        </Flex>
        {podeEditar && (
          <Input.TextArea
            placeholder={t("web.billing.notes")}
            value={obs}
            onChange={(e) => setObs(e.target.value)}
            autoSize={{ minRows: 1 }}
            style={{ marginTop: 12 }}
          />
        )}
        {erro && (
          <Alert type="error" showIcon title={erro} style={{ marginTop: 12 }} />
        )}
      </Modal>
      {impressao}
    </>
  );
}

function DataMobile({
  titulo,
  data,
  onChange,
  min,
  max,
}: {
  titulo: string;
  data: Dayjs;
  onChange: (d: Dayjs) => void;
  min?: Dayjs;
  max?: Dayjs;
}) {
  const ref = useRef<{ open: () => void }>(null);
  return (
    <List.Item title={titulo} arrow onClick={() => ref.current?.open()}>
      <DataCampo
        ref={ref}
        value={data.format(ISO)}
        min={min?.toDate()}
        max={max?.toDate()}
        onChange={(v) => v && onChange(dayjs(v))}
      />
    </List.Item>
  );
}

/** Folha para imprimir / guardar em PDF (o "Guardar como PDF" do browser):
 *  só ela aparece na impressão. Um proprietário por página. */
function FolhaImpressao({
  grupos,
  donos,
  comDetalhe = false,
  onFim,
}: {
  grupos: Grupo[];
  donos: Map<number, DonoFat>;
  comDetalhe?: boolean;
  onFim: () => void;
}) {
  const t = useT();
  const tx = useTextosResumo();
  const { company_name, logo_base64 } = useBrand();
  const logo =
    logo_base64 &&
    (logo_base64.startsWith("data:")
      ? logo_base64
      : `data:image/png;base64,${logo_base64}`);

  const fimRef = useRef(onFim);
  fimRef.current = onFim;
  useEffect(() => {
    document.body.classList.add("a-imprimir");
    const fim = () => {
      document.body.classList.remove("a-imprimir");
      fimRef.current();
    };
    window.addEventListener("afterprint", fim, { once: true });
    // Dá tempo ao React de pôr a folha no ecrã antes de abrir a impressão.
    const id = window.setTimeout(() => window.print(), 50);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("afterprint", fim);
      document.body.classList.remove("a-imprimir");
    };
  }, []);

  const celula = {
    border: "1px solid #ccc",
    padding: "4px 6px",
    fontSize: 12,
  } as const;
  return createPortal(
    <div className="folha-impressao">
      {grupos.map((g, i) => {
        const d = donos.get(g.dono_id ?? -1);
        return (
          <section
            key={g.chave}
            style={{
              pageBreakBefore: i ? "always" : undefined,
              fontFamily: "sans-serif",
              color: "#000",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                marginBottom: 16,
              }}
            >
              {logo && (
                <img
                  src={logo}
                  alt=""
                  style={{ height: 48, objectFit: "contain" }}
                />
              )}
              <div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>
                  {company_name}
                </div>
                <div style={{ fontSize: 12 }}>
                  {t("web.billing.print_title")}
                </div>
              </div>
              <div style={{ marginLeft: "auto", fontSize: 12 }}>
                {t("web.billing.print_date", {
                  data: dayjs().format("DD/MM/YYYY"),
                })}
              </div>
            </div>
            <div style={{ marginBottom: 12, fontSize: 13 }}>
              <div style={{ fontWeight: 700 }}>
                {d?.nome_completo || g.nome}
              </div>
              {d?.nif && <div>{t("web.billing.nif", { nif: d.nif })}</div>}
              {tx.morada(d) && <div>{tx.morada(d)}</div>}
            </div>
            {soSemen(g.linhas) ? (
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    {[
                      t("label.garanhao"),
                      t("web.billing.col.straws"),
                      t("web.billing.col.diff"),
                      t("web.billing.col.period"),
                      t("web.billing.col.days"),
                      t("web.billing.col.straw_days"),
                    ].map((h) => (
                      <th key={h} style={{ ...celula, textAlign: "left", background: "#f2f2f2" }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filasSemen(g.linhas).map((f) => (
                    <tr key={`${f.garanhao}|${f.inicio}`}>
                      {f.i === 0 && (
                        <td style={{ ...celula, fontWeight: 700 }} rowSpan={f.n}>
                          {f.garanhao}
                        </td>
                      )}
                      <td style={{ ...celula, textAlign: "right" }}>{f.palhetas}</td>
                      <td style={{ ...celula, textAlign: "right" }}>{textoDiferenca(f.diferenca)}</td>
                      <td style={celula}>
                        {dataCurta(f.inicio)} – {dataCurta(f.fim)}
                      </td>
                      <td style={{ ...celula, textAlign: "right" }}>{f.dias}</td>
                      <td style={{ ...celula, textAlign: "right" }}>{f.quantidade}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {tx.cabecalhos(soKm(g.linhas)).map((h) => (
                    <th
                      key={h}
                      style={{
                        ...celula,
                        textAlign: "left",
                        background: "#f2f2f2",
                      }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {g.linhas.map((l) => (
                  <tr key={`${l.tipo}-${l.ref_id}-${l.inicio}`}>
                    <td style={celula}>
                      {tx.tipo(l)} — {l.descricao}
                      {comDetalhe && l.detalhe?.length ? <div style={{ fontSize: 11, color: "#555" }}>{l.detalhe.join(" · ")}</div> : null}
                    </td>
                    <td style={celula}>{tx.periodo(l)}</td>
                    {!soKm(g.linhas) && (
                      <td style={{ ...celula, textAlign: "right" }}>
                        {tx.palhetas(l)}
                      </td>
                    )}
                    <td style={{ ...celula, textAlign: "right" }}>
                      {tx.dias(l)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            )}
            {g.movimentos.length > 0 && (
              <div style={{ marginTop: 12, fontSize: 12 }}>
                <div style={{ fontWeight: 700 }}>
                  {t("web.billing.changes")}
                </div>
                {g.movimentos.map(({ lote, m }, j) => (
                  <div key={j}>
                    {lote} — {tx.mov(m)}
                  </div>
                ))}
              </div>
            )}
            <div
              style={{
                marginTop: 12,
                textAlign: "right",
                fontWeight: 700,
                fontSize: 13,
              }}
            >
              {soSemen(g.linhas)
                ? t("web.billing.total_straw_days", { q: quantidade(g.linhas) })
                : (g.linhas.every((l) => l.tipo === "deslocacao") ? t("web.billing.total_km", { km: Math.round(g.dias * 10) / 10 }) : t("web.billing.total_owner", { dias: g.dias + g.ds }))}
            </div>
          </section>
        );
      })}
    </div>,
    document.body,
  );
}
