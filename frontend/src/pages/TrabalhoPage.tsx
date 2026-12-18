import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import dayjs, { type Dayjs } from "dayjs";
import { Alert, Button, Card, Col, DatePicker, Flex, Input, Modal, Popover, Row, Select, Space, Statistic, Switch, Table, Tag, Tooltip, Typography } from "antd";
import { CheckOutlined, CloseOutlined, DownloadOutlined, EnvironmentOutlined, FilterOutlined, LeftOutlined, RightOutlined, WarningOutlined } from "@ant-design/icons";
import {
  Button as MButton,
  DatePicker as MDatePicker,
  Dialog,
  DotLoading,
  ErrorBlock,
  Grid,
  Input as MInput,
  List,
  Popup,
  SearchBar,
  Selector,
  SwipeAction,
  Switch as MSwitch,
  Tag as MTag,
} from "antd-mobile";

import { api } from "../api/client";
import { useOffline } from "../offline/fila";
import { useT } from "../i18n/I18n";
import { useUser } from "../components/User";
import { useBrand } from "../components/Brand";
import { useDebounced, useIsMobile } from "../components/responsive";
import { confirmar, notifySuccess, useErrorMessage, useNotifyError } from "../components/errors";
import { Cabecalho } from "../components/mobile";
import { usePesquisaAnimais, type AnimalPesquisa } from "./estadias/api";
import { ProximaConsulta } from "./animal/ProximaConsulta";
import { ExportarTrabalho, TIPOS_TRABALHO, type TipoTrabalho } from "./ExportarTrabalho";
import { abrirMapa } from "./animal/Localizacao";
import { EscolherSemen } from "./animal/InseminacaoFresca";
import { FORMATO_DATA } from "../components/datas";
import { VoltaHojeBarra } from "./deslocacoes/DeslocacoesPage";

interface Tarefa {
  tarefa_id: number;
  animal_id: number;
  animal: string | null;
  dono: string | null;
  tipo: string;
  motivo?: string | null;
  urgencia: string;
  utilizador: string | null;
  dias_atraso?: number;
  concluida_por?: string | null;
  /** Onde está a égua: externa (em casa do cliente), na clínica, ou sem entrada aberta. */
  situacao?: "externa" | "clinica" | null;
  /** Externas: link "Abrir no mapa" (caminho até lá). */
  mapa?: string | null;
}
interface Trabalho {
  dia: string;
  resumo: { total: number; feitas: number; por_fazer: number; atrasadas: number };
  por_fazer: Tarefa[];
  atrasadas: Tarefa[];
  feitas: Tarefa[];
  sem_proxima: SemProxima[];
  receptoras_pg?: SemProxima[];
}
interface SemProxima {
  animal_id: number;
  animal: string;
  dono: string | null;
  /** Receptora sem embrião: dia do ciclo (D10+). */
  dia?: number;
}

// Fecham-se com a resposta (registo clínico, DG, inseminação): sem "Concluir".
const PEDEM_RESPOSTA = new Set(["verificar_ovulacao", "diagnostico_gestacao", "confirmacao_gestacao", "segunda_confirmacao", "inseminar"]);

const COR_URGENCIA: Record<string, string> = { urgente: "#dc2626", hoje: "#b45309", amanha: "#94a3b8", observacao: "#cbd5e1" };
const FMT = "YYYY-MM-DD";

// Retângulos à frente de cada tarefa: tratamentos a amarelo (com o que é: PG,
// Ocitocina…), consultas e diagnósticos a verde, tudo o que é urgente a vermelho.
const CONSULTAS = new Set([
  "observacao_clinica",
  "primeira_observacao",
  "verificar_ovulacao",
  "diagnostico_gestacao",
  "confirmacao_gestacao",
  "segunda_confirmacao",
  "transferencia_embriao",
]);
const SEMPRE_URGENTES = new Set(["inseminar", "induzir"]);
// Só os tratamentos se confirmam / cancelam à mão (as consultas fecham-se na
// consulta); ao confirmar pergunta-se quem fez e uma observação.
const TRATAMENTOS = new Set(["tratamento", "induzir"]);
const podeConcluir = (a: Tarefa) => !CONSULTAS.has(a.tipo) && !PEDEM_RESPOSTA.has(a.tipo);
const podeCancelar = (a: Tarefa) => !CONSULTAS.has(a.tipo);
const CORES = { vermelho: "#dc2626", amarelo: "#d48806", verde: "#389e0d" } as const;
type Cor = keyof typeof CORES;

function etiquetas(a: Tarefa, t: (k: string) => string): { textos: string[]; cor: Cor | null } {
  const urgente = a.urgencia === "urgente" || SEMPRE_URGENTES.has(a.tipo);
  let textos = [t(`web.task.${a.tipo}`)];
  // "Tratamento: PG 1× · Ocitocina 2× 8h" → PG, Ocitocina.
  if (a.tipo === "tratamento" && a.motivo)
    textos = a.motivo
      .replace(/^Tratamento:\s*/, "")
      .split(" · ")
      .map((p) => p.split(" ")[0])
      .filter(Boolean);
  // "Induzir — hCG às 20:00" → Induzir 20:00.
  const hora = a.tipo === "induzir" && a.motivo?.match(/às (\d{2}:\d{2})/)?.[1];
  if (hora) textos = [`${textos[0]} ${hora}`];
  const cor: Cor | null = urgente ? "vermelho" : a.tipo === "tratamento" ? "amarelo" : CONSULTAS.has(a.tipo) ? "verde" : null;
  return { textos, cor };
}

const COR_ANTD: Record<Cor, string> = { vermelho: "red", amarelo: "gold", verde: "green" };

function Etiquetas({ a }: { a: Tarefa }) {
  const t = useT();
  const { textos, cor } = etiquetas(a, t);
  return (
    <>
      {textos.map((x) => (
        <Tag key={x} color={cor ? COR_ANTD[cor] : undefined} style={{ marginInlineEnd: 4 }}>
          {x}
        </Tag>
      ))}
    </>
  );
}

function EtiquetasMobile({ a }: { a: Tarefa }) {
  const t = useT();
  const { textos, cor } = etiquetas(a, t);
  return (
    <>
      {textos.map((x) => (
        <MTag key={x} color={cor ? CORES[cor] : "default"} fill="outline" style={{ marginRight: 4 }}>
          {x}
        </MTag>
      ))}
    </>
  );
}

/** Externa ou Na clínica, ao lado do nome (como na ficha da égua). */
function Onde({ a }: { a: Tarefa }) {
  const t = useT();
  const isMobile = useIsMobile();
  if (!a.situacao) return null;
  const texto = a.situacao === "externa" ? t("web.stays.kind.externo") : t("web.stays.in_clinic");
  // Externas: o mapa abre o caminho até lá (sem abrir a ficha).
  const mapa = a.mapa && (
    <a
      onClick={(e) => {
        e.stopPropagation();
        abrirMapa(a.mapa!);
      }}
      title={t("web.location.open_map")}
      style={{ marginLeft: 4 }}
    >
      <EnvironmentOutlined />
    </a>
  );
  return isMobile ? (
    <>
      <MTag color={a.situacao === "externa" ? "default" : "primary"} fill="outline" style={{ marginLeft: 6, fontWeight: 400 }}>
        {texto}
      </MTag>
      {mapa}
    </>
  ) : (
    <>
      <Tag color={a.situacao === "externa" ? undefined : "blue"} style={{ marginLeft: 6, fontWeight: 400 }}>
        {texto}
      </Tag>
      {mapa}
    </>
  );
}

type Situacao = "todas" | "clinica" | "externas";
const SITUACOES: Situacao[] = ["todas", "clinica", "externas"];

/** Estado no endereço (dia, filtros) e pedidos — comum às duas versões. */
function useTrabalho() {
  const t = useT();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useUser();
  const [params, setParams] = useSearchParams();
  const pedido = params.get("dia");
  const dia: Dayjs = pedido && /^\d{4}-\d{2}-\d{2}$/.test(pedido) ? dayjs(pedido) : dayjs().startOf("day");
  const ehHoje = dia.isSame(dayjs(), "day");
  const minhas = params.get("minhas") === "1";
  const notifyError = useNotifyError();
  const dono = params.get("dono");
  // Égua do "Inseminar" escolhido (fica montada para a janela do fresco abrir a seguir).
  const [semen, setSemen] = useState<{ id: number; aberto: boolean } | null>(null);
  // Tratamento a confirmar (pergunta quem fez e a observação).
  const [feito, setFeito] = useState<Tarefa | null>(null);
  // Filtro por tipo: tratamentos (amarelo), consultas e diagnósticos (verde), urgentes (vermelho).
  const tipoSel = (TIPOS_TRABALHO.find((x) => x === params.get("tipo")) ?? "todos") as TipoTrabalho;
  // Filtro: todas, só as que estão na clínica, ou só as externas.
  const situacaoSel = (SITUACOES.find((x) => x === params.get("onde")) ?? "todas") as Situacao;

  // Tarefas automáticas de 1.ª observação, ao abrir (como a app atual).
  const gerar = useMutation({
    mutationFn: () => api<{ criadas: number }>("/trabalho/gerar", "POST"),
    onSuccess: (r) => {
      if (r.criadas > 0) {
        notifySuccess(t("web.daily.created_auto", { n: r.criadas, count: r.criadas }));
        queryClient.invalidateQueries({ queryKey: ["trabalho"] });
      }
    },
  });
  useEffect(() => gerar.mutate(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const q = useQuery({
    queryKey: ["trabalho", dia.format(FMT)],
    queryFn: () => api<Trabalho>(`/trabalho?dia=${dia.format(FMT)}`),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
    // Só depois de criar as tarefas automáticas (senão a lista vinha sem elas).
    enabled: !gerar.isPending && !gerar.isIdle,
  });

  // Concluir / cancelar à mão (também as em atraso).
  const acao = useMutation({
    mutationFn: ({ tarefa, como, corpo }: { tarefa: Tarefa; como: "concluir" | "cancelar"; corpo?: { observacoes: string; feito_por: string } }) =>
      api(`/trabalho/${tarefa.tarefa_id}/${como}`, "POST", como === "concluir" ? (corpo ?? {}) : undefined),
    // Sai logo da lista (sem esperar pela resposta); volta se der erro.
    onMutate: ({ tarefa }) =>
      queryClient.setQueriesData<Trabalho>({ queryKey: ["trabalho"] }, (d) =>
        d && {
          ...d,
          // Os números do topo também mudam logo.
          resumo: {
            ...d.resumo,
            por_fazer: Math.max(0, d.resumo.por_fazer - 1),
            atrasadas: Math.max(0, d.resumo.atrasadas - (tarefa.dias_atraso ? 1 : 0)),
          },
          por_fazer: d.por_fazer.filter((x) => x.tarefa_id !== tarefa.tarefa_id),
          atrasadas: d.atrasadas.filter((x) => x.tarefa_id !== tarefa.tarefa_id),
        },
      ),
    onSuccess: (_, v) => notifySuccess(t(v.como === "concluir" ? "web.daily.completed" : "web.daily.cancelled")),
    onError: notifyError,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["trabalho"] }),
  });

  // Um tratamento urgente aparece também em "Tratamentos" (e em "Urgentes").
  const doTipo = (x: Tarefa) =>
    tipoSel === "todos" ||
    (tipoSel === "tratamentos" && x.tipo === "tratamento") ||
    (tipoSel === "consultas" && CONSULTAS.has(x.tipo)) ||
    (tipoSel === "urgentes" && etiquetas(x, t).cor === "vermelho");
  // Tarefas concluídas/canceladas sem rede (na fila do aparelho) já não aparecem.
  const { fila } = useOffline();
  const naFila = new Set(fila.map((i) => /^\/trabalho\/(\d+)\/(concluir|cancelar)$/.exec(i.caminho)?.[1]).filter(Boolean).map(Number));
  const filtrar = (lista: Tarefa[]) =>
    lista.filter(
      (x) =>
        !naFila.has(x.tarefa_id) &&
        (!minhas || x.utilizador === user.username) &&
        (!dono || x.dono === dono) &&
        doTipo(x) &&
        (situacaoSel === "todas" || (situacaoSel === "externas" ? x.situacao === "externa" : x.situacao === "clinica")),
    );
  const donos = useMemo(
    () => [...new Set([...(q.data?.por_fazer ?? []), ...(q.data?.atrasadas ?? [])].map((x) => x.dono).filter(Boolean) as string[])].sort(),
    [q.data],
  );
  const atualizar = (k: string, v: string | null) =>
    setParams(
      (p) => {
        const r = new URLSearchParams(p);
        if (v) r.set(k, v);
        else r.delete(k);
        return r;
      },
      { replace: true },
    );

  return {
    t,
    q,
    dia,
    ehHoje,
    minhas,
    dono,
    donos,
    porFazer: filtrar(q.data?.por_fazer ?? []),
    atrasadas: filtrar(q.data?.atrasadas ?? []),
    feitas: q.data?.feitas ?? [],
    semProxima: q.data?.sem_proxima ?? [],
    receptorasPg: q.data?.receptoras_pg ?? [],
    nFiltros: (minhas ? 1 : 0) + (dono ? 1 : 0) + (tipoSel !== "todos" ? 1 : 0) + (situacaoSel !== "todas" ? 1 : 0),
    situacao: situacaoSel,
    mudarSituacao: (v: Situacao) => atualizar("onde", v === "todas" ? null : v),
    filtroTipo: tipoSel,
    mudarTipo: (v: TipoTrabalho) => atualizar("tipo", v === "todos" ? null : v),
    irPara: (d: Dayjs) => atualizar("dia", d.isSame(dayjs(), "day") ? null : d.format(FMT)),
    mudarMinhas: (v: boolean) => atualizar("minhas", v ? "1" : null),
    mudarDono: (v: string | null) => atualizar("dono", v),
    // Tocar numa tarefa abre a ficha do animal logo no Diário clínico (onde
    // se faz o registo do dia). Nos garanhões, que não têm diário, abre o resumo.
    // "Inseminar" (da indução) abre logo a inseminação dessa égua.
    // "Inseminar" pergunta, como o INS da consulta, se o sémen é fresco ou congelado.
    // "Transferência de embrião" abre a página da transferência (as receptoras).
    abrir: (x: Tarefa) =>
      x.tipo === "inseminar"
        ? setSemen({ id: x.animal_id, aberto: true })
        : x.tipo === "transferencia_embriao"
        ? navigate(`/animais/${x.animal_id}/transferencia`)
        : navigate(`/animais/${x.animal_id}${x.tipo === "colheita" ? "" : "?tab=diario"}`),
    semen,
    fecharSemen: () => setSemen((s) => s && { ...s, aberto: false }),
    nome: (x: Tarefa) => (x.tipo === "colheita" ? t("web.daily.collection_of", { name: x.animal ?? "—" }) : (x.animal ?? "—")),
    tipo: (x: Tarefa) => t(`web.task.${x.tipo}`),
    // Tarefas com pormenor útil (hora da indução, o tratamento a fazer).
    // Sem o "Tratamento:" à frente (o retângulo amarelo já diz o que é).
    detalhe: (x: Tarefa) =>
      ["inseminar", "induzir", "tratamento", "observacao_clinica"].includes(x.tipo) && x.motivo ? x.motivo.replace(/^Tratamento:\s*/, "") : null,
    urgencia: (x: Tarefa) => t(`web.dashboard.urg.${x.urgencia}`),
    atraso: (n: number) => (n === 1 ? t("web.daily.ago_one") : t("web.daily.ago", { n })),
    titulo: () => (ehHoje ? t("web.daily.today_title") : t("web.daily.day_title", { dia: dia.format("DD/MM") })),
    // Noutro dia, "em atraso" é em relação a esse dia (o aviso do topo é sempre de hoje).
    tituloAtraso: () => (ehHoje ? t("web.daily.overdue") : t("web.daily.overdue_on", { dia: dia.format("DD/MM") })),
    concluir: (tarefa: Tarefa) => (TRATAMENTOS.has(tarefa.tipo) ? setFeito(tarefa) : acao.mutate({ tarefa, como: "concluir" })),
    feito,
    fecharFeito: () => setFeito(null),
    confirmarFeito: (observacoes: string, feito_por: string) => {
      if (feito) acao.mutate({ tarefa: feito, como: "concluir", corpo: { observacoes, feito_por } });
      setFeito(null);
    },
    cancelar: (tarefa: Tarefa) => acao.mutate({ tarefa, como: "cancelar" }),
    textoCancelar: (tarefa: Tarefa) =>
      t("web.daily.cancel_confirm", { tipo: t(`web.task.${tarefa.tipo}`), nome: tarefa.animal ?? "—" }),
  };
}
type T = ReturnType<typeof useTrabalho>;

export function TrabalhoPage() {
  const x = useTrabalho();
  return (
    <>
      {x.semen && <EscolherSemen eguaId={x.semen.id} aberto={x.semen.aberto} onClose={x.fecharSemen} />}
      <TratamentoFeito x={x} />
      {/* A volta de hoje (km): iniciar / terminar à mão de semear. */}
      {x.ehHoje && (
        <div style={{ marginBottom: useIsMobile() ? 0 : 12 }}>
          <VoltaHojeBarra />
        </div>
      )}
      {useIsMobile() ? <TrabalhoMobile x={x} /> : <TrabalhoDesktop x={x} />}
    </>
  );
}

/** Confirmar um tratamento feito: quem fez (por omissão quem confirma) e uma observação. */
function TratamentoFeito({ x }: { x: T }) {
  const t = useT();
  const user = useUser();
  const isMobile = useIsMobile();
  const aberto = !!x.feito;
  const pessoas = useQuery({
    queryKey: ["opcoes", "utilizadores"],
    queryFn: () => api<{ id: string; nome: string }[]>("/opcoes/utilizadores"),
    enabled: aberto,
  });
  const [por, setPor] = useState(user.username);
  const [obs, setObs] = useState("");
  useEffect(() => {
    if (!aberto) return;
    setPor(user.username);
    setObs("");
  }, [aberto, user.username]);
  const opcoes = (pessoas.data ?? [{ id: user.username, nome: user.nome || user.username }]).map((p) => ({ value: p.id, label: p.nome }));
  const titulo = x.feito && `${t("web.daily.done_title")} — ${x.nome(x.feito)}${x.detalhe(x.feito) ? ` · ${x.detalhe(x.feito)}` : ""}`;
  const ok = () => x.confirmarFeito(obs.trim(), por);
  if (isMobile)
    return (
      <Popup
        visible={aberto}
        onMaskClick={x.fecharFeito}
        bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: "14px 16px", paddingBottom: "calc(14px + env(safe-area-inset-bottom))" }}
      >
        <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 10 }}>{titulo}</div>
        <div style={{ fontSize: 13, color: "#999", marginBottom: 6 }}>{t("web.daily.done_by")}</div>
        <Selector columns={2} showCheckMark={false} options={opcoes} value={[por]} onChange={(v) => v.length && setPor(v[0])} />
        <div style={{ fontSize: 13, color: "#999", margin: "12px 0 6px" }}>{t("web.daily.done_notes")}</div>
        <MInput value={obs} onChange={setObs} maxLength={300} clearable style={{ border: "1px solid #ddd", borderRadius: 6, padding: "6px 10px" }} />
        <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
          <MButton block onClick={x.fecharFeito}>
            {t("web.common.cancel")}
          </MButton>
          <MButton block color="primary" onClick={ok}>
            {t("web.daily.done_ok")}
          </MButton>
        </div>
      </Popup>
    );
  return (
    <Modal open={aberto} title={titulo} onCancel={x.fecharFeito} onOk={ok} okText={t("web.daily.done_ok")} cancelText={t("web.common.cancel")} width={440}>
      <Flex vertical gap={12}>
        <div>
          <Typography.Text type="secondary">{t("web.daily.done_by")}</Typography.Text>
          <Select style={{ width: "100%", marginTop: 4 }} showSearch optionFilterProp="label" options={opcoes} value={por} onChange={setPor} />
        </div>
        <div>
          <Typography.Text type="secondary">{t("web.daily.done_notes")}</Typography.Text>
          <Input style={{ marginTop: 4 }} value={obs} maxLength={300} onChange={(e) => setObs(e.target.value)} onPressEnter={ok} autoFocus />
        </div>
      </Flex>
    </Modal>
  );
}

/** Cor do atraso: laranja, vermelho a partir de 3 dias, forte a partir de 7. */
function corAtraso(n: number) {
  return n >= 3 ? "#dc2626" : "#d97706";
}

// ── Computador ──────────────────────────────────────────────────────────────

function TrabalhoDesktop({ x }: { x: T }) {
  const { t } = x;
  const [exportar, setExportar] = useState(false);
  const { primary_color } = useBrand();
  const errorMessage = useErrorMessage();
  const r = x.q.data?.resumo;

  if (x.q.isError) return <Alert type="error" showIcon title={errorMessage(x.q.error)} />;

  const linha = (tarefa: Tarefa) => ({
    onClick: () => x.abrir(tarefa),
    style: {
      cursor: "pointer",
      boxShadow: `inset 3px 0 0 ${tarefa.dias_atraso ? "#dc2626" : (COR_URGENCIA[tarefa.urgencia] ?? "transparent")}`,
    },
  });
  const acoes = {
    key: "acoes",
    width: 76,
    render: (_: unknown, a: Tarefa) => (
      <Space size={2} onClick={(e) => e.stopPropagation()}>
        {podeConcluir(a) && (
          <Tooltip title={t("web.daily.complete")}>
            <Button size="small" type="text" icon={<CheckOutlined />} aria-label={t("web.daily.complete")} onClick={() => x.concluir(a)} />
          </Tooltip>
        )}
        {podeCancelar(a) && (
        <Tooltip title={t("web.daily.cancel_task")}>
          <Button
            size="small"
            type="text"
            icon={<CloseOutlined />}
            aria-label={t("web.daily.cancel_task")}
            onClick={() =>
              confirmar({
                titulo: t("web.daily.cancel_task"),
                texto: x.textoCancelar(a),
                ok: t("web.daily.cancel_task"),
                cancelar: t("web.daily.keep"),
                perigo: true,
                onOk: () => x.cancelar(a),
              })
            }
          />
        </Tooltip>
        )}
      </Space>
    ),
  };
  const colunas = [
    {
      title: "#",
      key: "n",
      width: 44,
      render: (_: unknown, __: Tarefa, i: number) => <Typography.Text type="secondary">{i + 1}</Typography.Text>,
    },
    {
      title: t("web.dashboard.mare"),
      key: "animal",
      render: (_: unknown, a: Tarefa) => (
        <>
          <Typography.Text strong>{x.nome(a)}</Typography.Text>
          <Onde a={a} />
        </>
      ),
    },
    { title: t("web.dashboard.owner"), dataIndex: "dono", render: (v: string | null) => v ?? "—" },
    {
      title: t("web.dashboard.task_type"),
      key: "tipo",
      render: (_: unknown, a: Tarefa) => (
        <>
          <Etiquetas a={a} />
          {x.detalhe(a) && (
            <div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {x.detalhe(a)}
              </Typography.Text>
            </div>
          )}
        </>
      ),
    },
  ];

  return (
    <Flex vertical gap={12}>
      <ExportarTrabalho aberto={exportar} onClose={() => setExportar(false)} dia={x.dia} donoNome={x.dono} tipoInicial={x.filtroTipo} />
      <Card size="small">
        <Flex gap={48} align="center" wrap>
          <Statistic title={t("web.daily.kpi.todo")} value={r?.por_fazer ?? "—"} styles={{ content: { color: primary_color } }} />
          <Statistic title={t("web.daily.kpi.tasks")} value={r?.total ?? "—"} />
          <Statistic title={t("web.daily.kpi.done")} value={r?.feitas ?? "—"} />
          {!!r?.atrasadas && (
            <Tag color="red" icon={<WarningOutlined />} style={{ fontSize: 13, padding: "4px 10px" }}>
              {t("web.daily.overdue_banner", { n: r.atrasadas })}
            </Tag>
          )}
          <div style={{ marginLeft: "auto" }}>
            <PesquisaAnimal />
          </div>
        </Flex>
      </Card>
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={14}>
          <Card
            size="small"
            title={`${x.titulo()} (${x.porFazer.length})`}
            extra={
              <Space size={6}>
              <Button size="small" icon={<DownloadOutlined />} onClick={() => setExportar(true)}>
                {t("web.daily.export.button")}
              </Button>
              <Popover
                trigger="click"
                placement="bottomRight"
                content={
                  <Space orientation="vertical" style={{ width: 240 }}>
                    <Flex justify="space-between" align="center">
                      {t("web.daily.mine")}
                      <Switch checked={x.minhas} onChange={x.mudarMinhas} />
                    </Flex>
                    <Select
                      allowClear
                      style={{ width: "100%" }}
                      placeholder={`${t("web.dashboard.owner")}: ${t("web.stays.animals.all")}`}
                      value={x.dono}
                      onChange={(v) => x.mudarDono(v ?? null)}
                      options={x.donos.map((d) => ({ value: d, label: d }))}
                    />
                    <Select
                      style={{ width: "100%" }}
                      value={x.filtroTipo}
                      onChange={(v) => x.mudarTipo(v)}
                      options={TIPOS_TRABALHO.map((v) => ({ value: v, label: `${t("web.daily.type.label")}: ${t(`web.daily.type.${v}`)}` }))}
                    />
                    <Select
                      style={{ width: "100%" }}
                      value={x.situacao}
                      onChange={(v) => x.mudarSituacao(v)}
                      options={SITUACOES.map((v) => ({ value: v, label: `${t("web.daily.where.label")}: ${t(`web.daily.where.${v}`)}` }))}
                    />
                  </Space>
                }
              >
                <Button size="small" icon={<FilterOutlined />}>
                  {t("common.filters")}
                  {x.nFiltros > 0 && ` (${x.nFiltros})`}
                </Button>
              </Popover>
              </Space>
            }
          >
            <Flex gap={6} align="center" style={{ marginBottom: 10 }}>
              <Button icon={<LeftOutlined />} onClick={() => x.irPara(x.dia.subtract(1, "day"))} />
              <DatePicker value={x.dia} onChange={(d) => d && x.irPara(d)} allowClear={false} format={FORMATO_DATA} />
              <Button icon={<RightOutlined />} onClick={() => x.irPara(x.dia.add(1, "day"))} />
              {!x.ehHoje && (
                <Button type="link" onClick={() => x.irPara(dayjs())}>
                  {t("web.transfer.today")}
                </Button>
              )}
            </Flex>
            <Table<Tarefa>
              size="small"
              rowKey="tarefa_id"
              loading={x.q.isFetching}
              dataSource={x.porFazer}
              pagination={false}
              scroll={{ y: "calc(100vh - 420px)" }}
              onRow={linha}
              locale={{
                emptyText:
                  x.nFiltros && x.q.data?.por_fazer.length
                    ? t("web.daily.none_filters")
                    : x.ehHoje
                      ? t("web.daily.none_today")
                      : t("web.daily.none_day"),
              }}
              columns={[
                ...colunas,
                {
                  title: t("web.dashboard.urgency"),
                  key: "urg",
                  width: 110,
                  render: (_, a) => <Typography.Text type="secondary">{x.urgencia(a)}</Typography.Text>,
                },
                acoes,
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Flex vertical gap={12}>
            <FaltaProxima lista={x.semProxima} />
            <FaltaProxima lista={x.receptorasPg} pg />
            <Card size="small" title={<span style={{ color: "#dc2626" }}>{`${x.tituloAtraso()} (${x.atrasadas.length})`}</span>}>
              <Table<Tarefa>
                size="small"
                rowKey="tarefa_id"
                dataSource={x.atrasadas}
                pagination={false}
                scroll={{ y: 190 }}
                showHeader={false}
                onRow={linha}
                locale={{ emptyText: t("web.daily.no_overdue") }}
                columns={[
                  ...colunas.slice(1, 2),
                  ...colunas.slice(3),
                  {
                    key: "atraso",
                    width: 100,
                    render: (_, a) => (
                      <span style={{ color: corAtraso(a.dias_atraso ?? 0), fontWeight: (a.dias_atraso ?? 0) >= 7 ? 700 : 400 }}>
                        {x.atraso(a.dias_atraso ?? 0)}
                      </span>
                    ),
                  },
                  acoes,
                ]}
              />
            </Card>
            <Card size="small" title={`${t("web.daily.done_today")} (${x.feitas.length})`}>
              <Table<Tarefa>
                size="small"
                rowKey="tarefa_id"
                dataSource={x.feitas}
                pagination={false}
                scroll={{ y: 260 }}
                showHeader={false}
                locale={{ emptyText: t("web.daily.none_done") }}
                columns={[
                  { key: "ok", width: 28, render: () => <span style={{ color: primary_color }}>✓</span> },
                  { key: "nome", render: (_, a) => <Typography.Text type="secondary">{x.nome(a)}</Typography.Text> },
                  { key: "tipo", render: (_, a) => <Etiquetas a={a} /> },
                  { dataIndex: "concluida_por", width: 110, render: (v) => <Typography.Text type="secondary">{v ?? "—"}</Typography.Text> },
                ]}
              />
            </Card>
          </Flex>
        </Col>
      </Row>
    </Flex>
  );
}

// ── Telemóvel ───────────────────────────────────────────────────────────────

function TrabalhoMobile({ x }: { x: T }) {
  const { t } = x;
  const { primary_color } = useBrand();
  const errorMessage = useErrorMessage();
  const [filtros, setFiltros] = useState(false);
  const [exportar, setExportar] = useState(false);
  const [calendario, setCalendario] = useState(false);
  const r = x.q.data?.resumo;

  if (x.q.isError) return <ErrorBlock status="default" title={errorMessage(x.q.error)} description="" />;
  if (!x.q.data)
    return (
      <div style={{ textAlign: "center", padding: 48 }}>
        <DotLoading color="primary" />
      </div>
    );

  // Deslizar para a esquerda: concluir / cancelar.
  const item = (a: Tarefa, direita: React.ReactNode) => (
    <SwipeAction
      key={a.tarefa_id}
      rightActions={[
        ...(podeConcluir(a) ? [{ key: "concluir", text: t("web.daily.complete"), color: "primary", onClick: () => x.concluir(a) }] : []),
        ...(podeCancelar(a) ? [{
          key: "cancelar",
          text: t("web.daily.cancel_task"),
          color: "danger",
          onClick: () =>
            void Dialog.confirm({
              content: x.textoCancelar(a),
              confirmText: <span style={{ color: "var(--adm-color-danger)" }}>{t("web.daily.cancel_task")}</span>,
              cancelText: t("web.daily.keep"),
              onConfirm: () => x.cancelar(a),
            }),
        }] : []),
      ]}
    >
      <List.Item
        onClick={() => x.abrir(a)}
        arrow
        description={
          <>
            <EtiquetasMobile a={a} />
            {a.dono ?? "—"}
            {x.detalhe(a) && ` · ${x.detalhe(a)}`}
          </>
        }
        extra={direita}
        style={{ boxShadow: `inset 3px 0 0 ${a.dias_atraso ? "#dc2626" : (COR_URGENCIA[a.urgencia] ?? "transparent")}` }}
      >
        {x.nome(a)}
        <Onde a={a} />
      </List.Item>
    </SwipeAction>
  );

  return (
    <>
      <Grid columns={3} style={{ background: "#fff", padding: "10px 4px" }}>
        {(
          [
            [t("web.daily.kpi.todo"), r?.por_fazer, primary_color],
            [t("web.daily.kpi.tasks"), r?.total],
            [t("web.daily.kpi.done"), r?.feitas],
          ] as [string, number | undefined, string?][]
        ).map(([label, n, cor]) => (
          <Grid.Item key={label} style={{ textAlign: "center" }}>
            <div style={{ fontSize: 18, fontWeight: 700, color: cor }}>{n ?? "—"}</div>
            <div style={{ fontSize: 10, color: "#999" }}>{label}</div>
          </Grid.Item>
        ))}
      </Grid>
      {!!r?.atrasadas && (
        <div style={{ background: "#fef2f2", color: "#dc2626", padding: "6px 12px", fontWeight: 600, fontSize: 12 }}>
          ⚠︎ {t("web.daily.overdue_banner", { n: r.atrasadas })}
        </div>
      )}

      <div style={{ padding: "8px 12px 0", background: "#fff", marginTop: 8 }}>
        <PesquisaAnimal />
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", background: "#fff" }}>
        <MButton size="small" onClick={() => x.irPara(x.dia.subtract(1, "day"))}>
          ‹
        </MButton>
        <MButton size="small" style={{ flex: 1 }} onClick={() => setCalendario(true)}>
          {x.dia.format("DD/MM/YYYY")}
        </MButton>
        <MButton size="small" onClick={() => x.irPara(x.dia.add(1, "day"))}>
          ›
        </MButton>
        <MButton size="small" color={x.nFiltros ? "primary" : "default"} fill="outline" onClick={() => setFiltros(true)}>
          {t("common.filters")}
          {x.nFiltros > 0 && ` (${x.nFiltros})`}
        </MButton>
        <MButton size="small" fill="outline" onClick={() => setExportar(true)}>
          {t("web.daily.export.button")}
        </MButton>
      </div>
      <ExportarTrabalho aberto={exportar} onClose={() => setExportar(false)} dia={x.dia} donoNome={x.dono} tipoInicial={x.filtroTipo} />
      <MDatePicker
        visible={calendario}
        onClose={() => setCalendario(false)}
        value={x.dia.toDate()}
        min={dayjs().subtract(2, "year").toDate()}
        max={dayjs().add(1, "year").toDate()}
        onConfirm={(d) => x.irPara(dayjs(d))}
      />

      <List header={`${x.titulo()} (${x.porFazer.length})`}>
        {!x.porFazer.length ? (
          <List.Item>
            <span style={{ color: "#999" }}>
              {x.nFiltros && x.q.data.por_fazer.length
                ? t("web.daily.none_filters")
                : x.ehHoje
                  ? t("web.daily.none_today")
                  : t("web.daily.none_day")}
            </span>
          </List.Item>
        ) : (
          x.porFazer.map((a) => item(a, <span style={{ fontSize: 11, color: "#999" }}>{x.urgencia(a)}</span>))
        )}
      </List>

      <FaltaProxima lista={x.semProxima} />
      <FaltaProxima lista={x.receptorasPg} pg />

      <Cabecalho>
        <span style={{ color: "#dc2626" }}>
          {x.tituloAtraso()} ({x.atrasadas.length})
        </span>
      </Cabecalho>
      <List>
        {!x.atrasadas.length ? (
          <List.Item>
            <span style={{ color: "#999" }}>{t("web.daily.no_overdue")}</span>
          </List.Item>
        ) : (
          x.atrasadas.map((a) =>
            item(
              a,
              <span style={{ fontSize: 11, color: corAtraso(a.dias_atraso ?? 0), fontWeight: (a.dias_atraso ?? 0) >= 7 ? 700 : 400 }}>
                {x.atraso(a.dias_atraso ?? 0)}
              </span>,
            ),
          )
        )}
      </List>

      <List header={`${t("web.daily.done_today")} (${x.feitas.length})`}>
        {!x.feitas.length ? (
          <List.Item>
            <span style={{ color: "#999" }}>{t("web.daily.none_done")}</span>
          </List.Item>
        ) : (
          x.feitas.map((a) => (
            <List.Item
              key={a.tarefa_id}
              prefix={<span style={{ color: primary_color }}>✓</span>}
              description={<EtiquetasMobile a={a} />}
              extra={a.concluida_por ?? "—"}
            >
              <span style={{ color: "#888" }}>{x.nome(a)}</span>
            </List.Item>
          ))
        )}
      </List>

      <Popup
        visible={filtros}
        onMaskClick={() => setFiltros(false)}
        bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16 }}
      >
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 8 }}>{t("common.filters")}</div>
        <List style={{ "--border-top": "none" } as React.CSSProperties}>
          <List.Item extra={<MSwitch checked={x.minhas} onChange={x.mudarMinhas} />}>{t("web.daily.mine")}</List.Item>
        </List>
        <div style={{ color: "#999", margin: "10px 0 6px" }}>{t("web.dashboard.owner")}</div>
        <Selector
          columns={2}
          value={x.dono ? [x.dono] : []}
          onChange={(v) => x.mudarDono((v[0] as string) ?? null)}
          options={x.donos.map((d) => ({ value: d, label: d }))}
        />
        <div style={{ color: "#999", margin: "10px 0 6px" }}>{t("web.daily.type.label")}</div>
        <Selector
          columns={2}
          value={[x.filtroTipo]}
          onChange={(v) => v[0] && x.mudarTipo(v[0])}
          options={TIPOS_TRABALHO.map((v) => ({ value: v, label: t(`web.daily.type.${v}`) }))}
        />
        <div style={{ color: "#999", margin: "10px 0 6px" }}>{t("web.daily.where.label")}</div>
        <Selector
          columns={3}
          value={[x.situacao]}
          onChange={(v) => v[0] && x.mudarSituacao(v[0])}
          options={SITUACOES.map((v) => ({ value: v, label: t(`web.daily.where.${v}`) }))}
        />
        <MButton block color="primary" style={{ marginTop: 14 }} onClick={() => setFiltros(false)}>
          OK
        </MButton>
      </Popup>
    </>
  );
}

// ── Pesquisar animal (para ver um que não está na lista do dia) ─────────────

/** Éguas com consulta gravada e sem a próxima marcada: tocar abre logo a janela para a marcar. */
/** Éguas sem a próxima consulta marcada — ou (pg) receptoras sem embrião ao
 *  D10+, a quem se sugere PG. Tocar abre a janela da próxima consulta. */
function FaltaProxima({ lista, pg = false }: { lista: SemProxima[]; pg?: boolean }) {
  const t = useT();
  const isMobile = useIsMobile();
  const [egua, setEgua] = useState<SemProxima | null>(null);
  if (!lista.length) return null;
  const janela = egua && <ProximaConsulta animalId={egua.animal_id} nome={egua.animal} aberto onClose={() => setEgua(null)} />;
  const titulo = `${t(pg ? "web.embryo.pg_list_title" : "web.next_visit.daily_title")} (${lista.length})`;
  const dono = (e: SemProxima) => [e.dia != null && `D${e.dia}`, e.dono ?? "—"].filter(Boolean).join(" · ");
  if (isMobile)
    return (
      <>
        {janela}
        <Cabecalho>
          <span style={{ color: "#b45309" }}>{titulo}</span>
        </Cabecalho>
        <List>
          {lista.map((e) => (
            <List.Item key={e.animal_id} onClick={() => setEgua(e)} description={dono(e)} arrow>
              {e.animal}
            </List.Item>
          ))}
        </List>
      </>
    );
  return (
    <Card size="small" title={<span style={{ color: "#b45309" }}>{titulo}</span>}>
      {janela}
      <Table<SemProxima>
        size="small"
        rowKey="animal_id"
        dataSource={lista}
        pagination={false}
        showHeader={false}
        scroll={{ y: 190 }}
        onRow={(e) => ({ onClick: () => setEgua(e), style: { cursor: "pointer", boxShadow: "inset 3px 0 0 #b45309" } })}
        columns={[
          { key: "animal", render: (_, e) => <Typography.Text strong>{e.animal}</Typography.Text> },
          { key: "dono", render: (_, e) => <Typography.Text type="secondary">{dono(e)}</Typography.Text> },
        ]}
      />
    </Card>
  );
}

/** Abre a ficha; éguas e receptoras logo no Diário clínico. */
function useAbrirAnimal() {
  const navigate = useNavigate();
  return (a: AnimalPesquisa) => navigate(`/animais/${a.id}${a.tipo === "garanhao" ? "" : "?tab=diario"}`);
}

function PesquisaAnimal() {
  const t = useT();
  const isMobile = useIsMobile();
  const abrir = useAbrirAnimal();
  const [q, setQ] = useState("");
  const [aberto, setAberto] = useState(false);
  const pesquisa = usePesquisaAnimais(useDebounced(q, 250));
  const lista = pesquisa.data ?? [];
  const detalhe = (a: AnimalPesquisa) => `${t(`web.stays.animal.${a.tipo}`)} · ${a.proprietario ?? "—"}`;

  if (!isMobile)
    return (
      <Select
        showSearch
        filterOption={false}
        onSearch={setQ}
        loading={pesquisa.isFetching}
        placeholder={t("web.daily.search_animal")}
        value={null}
        style={{ width: 300 }}
        notFoundContent={t("web.common.no_results")}
        onChange={(id) => {
          const a = lista.find((x) => x.id === id);
          if (a) abrir(a);
        }}
        options={lista.map((a) => ({
          value: a.id,
          label: (
            <span>
              {a.nome} <Typography.Text type="secondary">· {detalhe(a)}</Typography.Text>
            </span>
          ),
        }))}
      />
    );

  return (
    <>
      <div onClick={() => setAberto(true)}>
        <SearchBar placeholder={t("web.daily.search_animal")} style={{ pointerEvents: "none" }} />
      </div>
      <Popup
        visible={aberto}
        onMaskClick={() => setAberto(false)}
        onClose={() => setAberto(false)}
        bodyStyle={{ borderTopLeftRadius: 8, borderTopRightRadius: 8, height: "80dvh", display: "flex", flexDirection: "column" }}
      >
        <div style={{ padding: "12px 12px 8px" }}>
          <SearchBar autoFocus value={q} onChange={setQ} placeholder={t("web.daily.search_animal")} />
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
          <List>
            {lista.map((a) => (
              <List.Item
                key={a.id}
                description={detalhe(a)}
                onClick={() => {
                  setAberto(false);
                  abrir(a);
                }}
              >
                {a.nome}
              </List.Item>
            ))}
          </List>
          {!lista.length && !pesquisa.isFetching && (
            <div style={{ padding: 24, textAlign: "center", color: "#999" }}>{t("web.common.no_results")}</div>
          )}
        </div>
      </Popup>
    </>
  );
}
