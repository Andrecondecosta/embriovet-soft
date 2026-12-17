import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs, { type Dayjs } from "dayjs";
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Flex,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import { CarOutlined, DeleteOutlined, EnvironmentOutlined } from "@ant-design/icons";
import { Button as MButton, Dialog, DotLoading, List, Popup, Stepper, TextArea as MTextArea } from "antd-mobile";

import { api, ficouOffline } from "../../api/client";
import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { notifySuccess, useNotifyError } from "../../components/errors";
import { dataCurta } from "../../components/csv";
import { SeletorPesquisa } from "../../components/mobile";
import { FORMATO_DATA } from "../../components/datas";
import { useUser } from "../../components/User";
import { useOpcoes } from "../stock/api";
import { pontoGps } from "./paragem";

interface Paragem {
  id: number;
  dono_id: number;
  cliente: string;
  em: string;
  animal: string | null;
  lat: number | null;
  lng: number | null;
  origem_ponto: "gps" | "cliente" | null;
  manual: boolean;
}
interface Volta {
  id: number;
  utilizador: string;
  nome: string;
  data: string;
  iniciada_em: string | null;
  terminada_em: string | null;
  km: number | null;
  estimado: boolean;
  km_ajustado: number | null;
  paragens: Paragem[];
  partes: {
    dono_id: number;
    cliente: string;
    km: number;
    faturado: boolean;
    /** O que se fez nos cavalos deste cliente nesse dia (junta-se sozinho). */
    feito: string[];
    /** O que mais se fez (escrito à mão). */
    notas: string | null;
  }[];
  /** Km de algum cliente editados à mão. */
  partes_manuais: boolean;
  clinica: { lat: number; lng: number } | null;
}

const FMT = "YYYY-MM-DD";
const GESTORES = ["Gestor", "Administrador"];

function useVoltasMutation<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const k of [["voltas"], ["faturacao"]]) qc.invalidateQueries({ queryKey: k });
    },
    onError: notifyError,
  });
}

export const useVoltaHoje = () => useQuery({ queryKey: ["voltas", "hoje"], queryFn: () => api<Volta | null>("/voltas/hoje") });

/** Percurso no Google Maps: clínica → paragens → clínica. */
const linkMapa = (v: Volta) => {
  const pts = [v.clinica, ...v.paragens.filter((p) => p.lat != null), v.clinica].filter(Boolean) as { lat: number; lng: number }[];
  return pts.length > 2 ? `https://www.google.com/maps/dir/${pts.map((p) => `${p.lat},${p.lng}`).join("/")}` : null;
};

// Com km de clientes editados à mão, o total é a soma deles.
const kmFinal = (v: Volta) =>
  v.partes_manuais ? Math.round(v.partes.reduce((s, p) => s + p.km, 0) * 10) / 10 : (v.km_ajustado ?? v.km);

/** As ações da volta de hoje: iniciar, "Cheguei a…", terminar. */
function useAcoesHoje() {
  const t = useT();
  const iniciar = useVoltasMutation(() => api("/voltas/iniciar", "POST", { em: new Date().toISOString() }));
  // No telemóvel, à porta do cliente: o GPS do aparelho. No computador o GPS
  // é o do escritório: usa o ponto do cliente (ou o indicado) e a hora escolhida.
  const isMobile = useIsMobile();
  const chegar = useVoltasMutation(async (x: { dono_id: number; em?: string; ponto?: { lat: number; lng: number } | null }) => {
    const gps = isMobile ? await pontoGps() : (x.ponto ?? null);
    const r = await api("/voltas/paragem", "POST", { dono_id: x.dono_id, ...(gps ?? {}), em: x.em ?? new Date().toISOString() });
    if (!ficouOffline(r)) notifySuccess(gps || !isMobile ? t("web.trips.stop_saved") : t("web.trips.stop_saved_no_gps"));
  });
  const terminar = useVoltasMutation((id: number) => api(`/voltas/${id}/terminar`, "POST", { em: new Date().toISOString() }));
  return { iniciar, chegar, terminar };
}

/** "Volta de hoje" em ponto pequeno (Trabalho diário): estado e botões. */
export function VoltaHojeBarra() {
  const t = useT();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const q = useVoltaHoje();
  const { iniciar, terminar } = useAcoesHoje();
  const v = q.data;
  const aberta = v && !v.terminada_em;
  const texto = !v
    ? t("web.trips.not_started")
    : aberta
      ? t("web.trips.ongoing", { n: v.paragens.length })
      : t("web.trips.done_today", { km: kmFinal(v) ?? "—" });
  const botao = !aberta ? (
    <Button size="small" type="primary" icon={<CarOutlined />} loading={iniciar.isPending} onClick={() => iniciar.mutate(undefined)}>
      {t("web.trips.start")}
    </Button>
  ) : (
    <Popconfirm title={t("web.trips.end_confirm")} okText={t("web.trips.end")} cancelText={t("web.common.cancel")} onConfirm={() => terminar.mutate(v!.id)}>
      <Button size="small" loading={terminar.isPending}>
        {t("web.trips.end")}
      </Button>
    </Popconfirm>
  );
  if (isMobile)
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", background: "#fff", borderBottom: "1px solid #f0f0f0", fontSize: 13 }}>
        <CarOutlined />
        <span onClick={() => navigate("/deslocacoes")} style={{ flex: 1 }}>
          {texto}
        </span>
        {!aberta ? (
          <MButton size="mini" color="primary" loading={iniciar.isPending} onClick={() => iniciar.mutate(undefined)}>
            {t("web.trips.start")}
          </MButton>
        ) : (
          <MButton
            size="mini"
            loading={terminar.isPending}
            onClick={() =>
              void Dialog.confirm({
                content: t("web.trips.end_confirm"),
                confirmText: t("web.trips.end"),
                cancelText: t("web.common.cancel"),
                onConfirm: () => terminar.mutate(v!.id),
              })
            }
          >
            {t("web.trips.end")}
          </MButton>
        )}
      </div>
    );
  return (
    <Card size="small">
      <Flex justify="space-between" align="center" gap={8} wrap>
        <Space>
          <CarOutlined />
          <Typography.Text>{texto}</Typography.Text>
          <a onClick={() => navigate("/deslocacoes")}>{t("web.trips.see")}</a>
        </Space>
        {botao}
      </Flex>
    </Card>
  );
}

/** Deslocações: a volta de hoje (paragens, km, a parte de cada cliente) e as anteriores. */
export function DeslocacoesPage() {
  const t = useT();
  const isMobile = useIsMobile();
  const user = useUser();
  const navigate = useNavigate();
  const gestor = GESTORES.includes(user.nivel);
  const hoje = useVoltaHoje();
  const [periodo, setPeriodo] = useState<[Dayjs, Dayjs]>([dayjs().startOf("month"), dayjs()]);
  const [quem, setQuem] = useState<string | null>(null);
  const lista = useQuery({
    queryKey: ["voltas", periodo[0].format(FMT), periodo[1].format(FMT), quem],
    queryFn: () =>
      api<Volta[]>(`/voltas?inicio=${periodo[0].format(FMT)}&fim=${periodo[1].format(FMT)}${quem ? `&utilizador=${encodeURIComponent(quem)}` : ""}`),
  });
  const clinica = useQuery({ queryKey: ["voltas", "clinica"], queryFn: () => api<{ lat: number; lng: number } | null>("/voltas/clinica") });
  const pessoas = [...new Map((lista.data ?? []).map((v) => [v.utilizador, v.nome])).entries()];

  // A localização da clínica e a dos cavalos editam-se em Definições › Deslocações.
  const semClinica = clinica.isSuccess && !clinica.data;
  const avisoClinica = semClinica && (
    <Alert
      type="warning"
      showIcon
      title={gestor ? t("web.trips.no_clinic") : t("web.trips.no_clinic_ask")}
      action={
        gestor && (
          <Button size="small" onClick={() => navigate("/definicoes/deslocacoes")}>
            {t("web.trips.go_settings")}
          </Button>
        )
      }
    />
  );

  if (isMobile)
    return (
      <>
        {avisoClinica && <div style={{ padding: 8 }}>{avisoClinica}</div>}
        <VoltaDetalhe v={hoje.data ?? null} hoje carregando={hoje.isPending} />
        <List header={t("web.trips.previous")}>
          {!lista.data ? (
            <List.Item>
              <DotLoading />
            </List.Item>
          ) : (
            lista.data
              .filter((v) => v.id !== hoje.data?.id)
              .map((v) => <VoltaLinhaMovel key={v.id} v={v} />)
          )}
        </List>
      </>
    );

  return (
    <Flex vertical gap={12}>
      {avisoClinica}
      <VoltaDetalhe v={hoje.data ?? null} hoje carregando={hoje.isPending} />
      <Card
        size="small"
        title={t("web.trips.previous")}
        extra={
          <Space wrap>
            {gestor && (
              <Select
                allowClear
                style={{ width: 200 }}
                placeholder={t("web.trips.all_vets")}
                value={quem}
                onChange={(v) => setQuem(v ?? null)}
                options={pessoas.map(([u, n]) => ({ value: u, label: n }))}
              />
            )}
            <DatePicker.RangePicker format={FORMATO_DATA} allowClear={false} value={periodo} onChange={(v) => v?.[0] && v[1] && setPeriodo([v[0], v[1]])} />
          </Space>
        }
      >
        <Table<Volta>
          size="small"
          rowKey="id"
          loading={lista.isFetching}
          dataSource={lista.data ?? []}
          pagination={{ defaultPageSize: 31, hideOnSinglePage: true }}
          locale={{ emptyText: t("web.trips.none") }}
          expandable={{ expandedRowRender: (v) => <VoltaDetalhe v={v} embutida /> }}
          columns={[
            { title: t("web.animal.col.date"), dataIndex: "data", width: 110, render: (d: string) => dataCurta(d) },
            ...(gestor ? [{ title: t("web.trips.vet"), dataIndex: "nome" }] : []),
            { title: t("web.trips.stops"), key: "p", width: 90, render: (_: unknown, v: Volta) => v.paragens.length },
            {
              title: "km",
              key: "km",
              width: 110,
              render: (_: unknown, v: Volta) => (
                <Space size={4}>
                  {kmFinal(v) ?? "—"}
                  {v.estimado && v.km_ajustado == null && <Tag>{t("web.trips.estimate")}</Tag>}
                </Space>
              ),
            },
            { title: t("web.trips.per_client"), key: "c", render: (_: unknown, v: Volta) => v.partes.map((p) => `${p.cliente} ${p.km}`).join(" · ") || "—" },
          ]}
        />
      </Card>
    </Flex>
  );
}

function VoltaLinhaMovel({ v }: { v: Volta }) {
  const [aberta, setAberta] = useState(false);
  const t = useT();
  return (
    <>
      <List.Item
        arrow
        onClick={() => setAberta(true)}
        extra={`${kmFinal(v) ?? "—"} km`}
        description={[v.nome, t("web.trips.n_stops", { n: v.paragens.length })].join(" · ")}
      >
        {dataCurta(v.data)}
      </List.Item>
      <Popup visible={aberta} onMaskClick={() => setAberta(false)} bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, maxHeight: "85dvh", overflowY: "auto" }}>
        <VoltaDetalhe v={v} embutida />
      </Popup>
    </>
  );
}

/** Uma volta: paragens (com tirar), km (acertar à mão), a parte de cada
 *  cliente e o percurso no mapa; a de hoje com "Cheguei a…" e terminar. */
function VoltaDetalhe({ v, hoje = false, embutida = false, carregando = false }: { v: Volta | null; hoje?: boolean; embutida?: boolean; carregando?: boolean }) {
  const t = useT();
  const isMobile = useIsMobile();
  const { iniciar, chegar, terminar } = useAcoesHoje();
  const tirar = useVoltasMutation(({ vid, pid }: { vid: number; pid: number }) => api(`/voltas/${vid}/paragens/${pid}`, "DELETE"));
  const ajustar = useVoltasMutation(({ vid, km }: { vid: number; km: number | null }) => api(`/voltas/${vid}/km`, "PUT", { km }));
  const gravarPartes = useVoltasMutation(({ vid, partes }: { vid: number; partes: { dono_id: number; km: number }[] }) =>
    api(`/voltas/${vid}/partes`, "PUT", { partes }),
  );
  const repor = useVoltasMutation((vid: number) => api(`/voltas/${vid}/repor`, "POST"));
  const [editarPartes, setEditarPartes] = useState<Record<number, number | null> | null>(null);
  const [notasDe, setNotasDe] = useState<{ dono_id: number; cliente: string; texto: string } | null>(null);
  const gravarNotas = useVoltasMutation(({ vid, dono_id, notas }: { vid: number; dono_id: number; notas: string }) =>
    api(`/voltas/${vid}/notas`, "PUT", { dono_id, notas }),
  );
  const donos = useOpcoes("proprietarios", true);
  const [cheguei, setCheguei] = useState(false);
  const [dono, setDono] = useState<number | null>(null);
  const [quando, setQuando] = useState<Dayjs>(dayjs());
  const [pontoTexto, setPontoTexto] = useState("");
  const [km, setKm] = useState<number | null>(null);
  const [acertar, setAcertar] = useState(false);
  const aberta = !!v && !v.terminada_em;
  const faturada = !!v?.partes.some((p) => p.faturado);
  const mapa = v && linkMapa(v);
  const opcoesDonos = (donos.data ?? []).map((d) => ({ value: d.id, label: d.nome }));
  const titulo = hoje ? t("web.trips.today") : v ? `${dataCurta(v.data)} · ${v.nome}` : "";
  const estado = !v
    ? t("web.trips.not_started")
    : aberta
      ? t("web.trips.ongoing_since", { hora: v.iniciada_em ? dayjs(v.iniciada_em).format("HH:mm") : dayjs(v.paragens[0]?.em).format("HH:mm") })
      : `${kmFinal(v) ?? "—"} km${v.estimado && v.km_ajustado == null ? ` (${t("web.trips.estimate")})` : ""}`;

  const fazerChegar = () => {
    if (!dono) return;
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(pontoTexto);
    chegar.mutate(
      { dono_id: dono, em: isMobile ? undefined : quando.toISOString(), ponto: m ? { lat: Number(m[1]), lng: Number(m[2]) } : null },
      { onSuccess: () => setCheguei(false) },
    );
  };
  const fazerAcertar = () => {
    if (v) ajustar.mutate({ vid: v.id, km }, { onSuccess: () => setAcertar(false) });
  };

  const acoesHoje = hoje && (
    <Space wrap>
      {!aberta && (
        <Button type="primary" icon={<CarOutlined />} loading={iniciar.isPending} onClick={() => iniciar.mutate(undefined)}>
          {t("web.trips.start")}
        </Button>
      )}
      <Button
        icon={<EnvironmentOutlined />}
        onClick={() => {
          setQuando(dayjs());
          setPontoTexto("");
          setCheguei(true);
        }}
      >
        {t("web.trips.arrived")}
      </Button>
      {aberta && (
        <Popconfirm title={t("web.trips.end_confirm")} okText={t("web.trips.end")} cancelText={t("web.common.cancel")} onConfirm={() => terminar.mutate(v!.id)}>
          <Button loading={terminar.isPending}>{t("web.trips.end")}</Button>
        </Popconfirm>
      )}
    </Space>
  );

  const corpo = (
    <Flex vertical gap={10}>
      <Typography.Text strong>{estado}</Typography.Text>
      {v && v.paragens.length > 0 && (
        <div>
          <Typography.Text type="secondary">{t("web.trips.stops")}</Typography.Text>
          {v.paragens.map((p) => (
            <Flex key={p.id} justify="space-between" align="center" style={{ padding: "4px 0", borderBottom: "1px solid #f5f5f5" }}>
              <span>
                <b>{dayjs(p.em).format("HH:mm")}</b> · {p.cliente}
                {p.animal && <Typography.Text type="secondary"> ({p.animal})</Typography.Text>}
                {p.lat == null && <Tag style={{ marginLeft: 6 }}>{t("web.trips.no_point")}</Tag>}
              </span>
              {!faturada && (
                <Popconfirm title={t("web.trips.remove_stop")} okText={t("btn.delete")} cancelText={t("web.common.cancel")} onConfirm={() => tirar.mutate({ vid: v.id, pid: p.id })}>
                  <Button type="text" size="small" danger icon={<DeleteOutlined />} />
                </Popconfirm>
              )}
            </Flex>
          ))}
        </div>
      )}
      {v && v.partes.length > 0 && (
        <div>
          <Typography.Text type="secondary">{t("web.trips.per_client")}</Typography.Text>
          {v.partes_manuais && <Tag style={{ marginLeft: 6 }}>{t("web.trips.edited")}</Tag>}
          {v.partes.map((p) => (
            <div key={p.dono_id} style={{ padding: "4px 0", borderBottom: "1px solid #f5f5f5" }}>
              <Flex justify="space-between" align="center" gap={8}>
                <span>
                  {p.cliente}: <b>{p.km} km</b> {p.faturado && <Tag color="green">{t("web.trips.invoiced")}</Tag>}
                </span>
                <Button size="small" type="link" onClick={() => setNotasDe({ dono_id: p.dono_id, cliente: p.cliente, texto: p.notas ?? "" })}>
                  {t("web.trips.edit_notes")}
                </Button>
              </Flex>
              {(p.feito.length > 0 || p.notas) && (
                <div style={{ fontSize: 12, color: "#666" }}>{[...p.feito, ...(p.notas ? [p.notas] : [])].join(" · ")}</div>
              )}
            </div>
          ))}
          {!aberta && !faturada && (
            <Space style={{ marginTop: 4 }} wrap>
              <Button size="small" onClick={() => setEditarPartes(Object.fromEntries(v.partes.map((p) => [p.dono_id, p.km])))}>
                {t("web.trips.edit_clients")}
              </Button>
              {(v.partes_manuais || v.km_ajustado != null) && (
                <Popconfirm title={t("web.trips.reset_confirm")} okText={t("web.trips.reset")} cancelText={t("web.common.cancel")} onConfirm={() => repor.mutate(v.id)}>
                  <Button size="small" type="link">
                    {t("web.trips.reset")}
                  </Button>
                </Popconfirm>
              )}
            </Space>
          )}
        </div>
      )}
      {v && (
        <Space wrap>
          {mapa && (
            <a href={mapa} target="_blank" rel="noreferrer">
              {t("web.trips.see_map")}
            </a>
          )}
          {!aberta && !faturada && v.paragens.length > 0 && (
            <Button
              size="small"
              onClick={() => {
                setKm(kmFinal(v));
                setAcertar(true);
              }}
            >
              {t("web.trips.adjust_km")}
            </Button>
          )}
        </Space>
      )}
      {acoesHoje}
    </Flex>
  );

  const escolherCliente = isMobile ? (
    <Popup visible={cheguei} onMaskClick={() => setCheguei(false)} bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16 }}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>{t("web.trips.arrived")}</div>
      <SeletorPesquisa<number> titulo={t("web.dashboard.owner")} value={dono} onChange={(x) => setDono(x ?? null)} opcoes={opcoesDonos} />
      <MButton block color="primary" disabled={!dono} loading={chegar.isPending} style={{ marginTop: 12 }} onClick={fazerChegar}>
        {t("web.trips.arrived_ok")}
      </MButton>
    </Popup>
  ) : (
    <Modal
      open={cheguei}
      title={t("web.trips.arrived")}
      onCancel={() => setCheguei(false)}
      onOk={fazerChegar}
      okText={t("web.trips.arrived_ok")}
      cancelText={t("web.common.cancel")}
      okButtonProps={{ disabled: !dono }}
      confirmLoading={chegar.isPending}
      destroyOnHidden
    >
      <Flex vertical gap={10}>
        <Select showSearch optionFilterProp="label" style={{ width: "100%" }} placeholder={t("web.dashboard.owner")} value={dono} onChange={setDono} options={opcoesDonos} />
        <div>
          <Typography.Text type="secondary">{t("web.trips.when")}</Typography.Text>
          <DatePicker
            showTime={{ format: "HH:mm" }}
            format={`${FORMATO_DATA} HH:mm`}
            allowClear={false}
            style={{ width: "100%", marginTop: 4 }}
            value={quando}
            disabledDate={(d: Dayjs) => d.isAfter(dayjs(), "day")}
            onChange={(d) => d && setQuando(d)}
          />
        </div>
        <div>
          <Typography.Text type="secondary">{t("web.trips.point_optional")}</Typography.Text>
          <Input style={{ marginTop: 4 }} placeholder="41.1496, -8.6110" value={pontoTexto} onChange={(e) => setPontoTexto(e.target.value)} />
        </div>
        <Typography.Text type="secondary">{t("web.trips.arrived_help_desktop")}</Typography.Text>
      </Flex>
    </Modal>
  );

  const acertarKm = isMobile ? (
    <Popup visible={acertar} onMaskClick={() => setAcertar(false)} bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16 }}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>{t("web.trips.adjust_km")}</div>
      <Stepper min={0} max={2000} step={1} value={km ?? 0} onChange={(x) => setKm(x)} />
      <MButton block color="primary" loading={ajustar.isPending} style={{ marginTop: 12 }} onClick={fazerAcertar}>
        {t("web.trips.save")}
      </MButton>
    </Popup>
  ) : (
    <Modal
      open={acertar}
      title={t("web.trips.adjust_km")}
      onCancel={() => setAcertar(false)}
      onOk={fazerAcertar}
      okText={t("web.trips.save")}
      cancelText={t("web.common.cancel")}
      confirmLoading={ajustar.isPending}
      destroyOnHidden
    >
      <InputNumber min={0} max={2000} value={km} onChange={(x) => setKm(x)} addonAfter="km" style={{ width: 180 }} />
      <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
        {t("web.trips.adjust_help")}
      </Typography.Paragraph>
    </Modal>
  );

  const fazerPartes = () => {
    if (!v || !editarPartes) return;
    const partes = v.partes
      .filter((p) => editarPartes[p.dono_id] != null && editarPartes[p.dono_id] !== p.km)
      .map((p) => ({ dono_id: p.dono_id, km: editarPartes[p.dono_id] ?? 0 }));
    if (!partes.length) return setEditarPartes(null);
    gravarPartes.mutate({ vid: v.id, partes }, { onSuccess: () => setEditarPartes(null) });
  };
  const linhasPartes = v?.partes.map((p) => (
    <Flex key={p.dono_id} justify="space-between" align="center" gap={8} style={{ padding: "4px 0" }}>
      <span>{p.cliente}</span>
      {isMobile ? (
        <Stepper min={0} max={2000} step={0.5} digits={1} value={editarPartes?.[p.dono_id] ?? 0} onChange={(x) => setEditarPartes((e) => ({ ...e, [p.dono_id]: x }))} />
      ) : (
        <InputNumber
          min={0}
          max={2000}
          step={0.5}
          precision={1}
          addonAfter="km"
          style={{ width: 140 }}
          value={editarPartes?.[p.dono_id] ?? null}
          onChange={(x) => setEditarPartes((e) => ({ ...e, [p.dono_id]: x }))}
        />
      )}
    </Flex>
  ));
  const janelaPartes = isMobile ? (
    <Popup visible={!!editarPartes} onMaskClick={() => setEditarPartes(null)} bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16 }}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>{t("web.trips.edit_clients")}</div>
      {linhasPartes}
      <div style={{ fontSize: 12, color: "#999", marginTop: 8 }}>{t("web.trips.edit_clients_help")}</div>
      <MButton block color="primary" loading={gravarPartes.isPending} style={{ marginTop: 12 }} onClick={fazerPartes}>
        {t("web.trips.save")}
      </MButton>
    </Popup>
  ) : (
    <Modal
      open={!!editarPartes}
      title={t("web.trips.edit_clients")}
      onCancel={() => setEditarPartes(null)}
      onOk={fazerPartes}
      okText={t("web.trips.save")}
      cancelText={t("web.common.cancel")}
      confirmLoading={gravarPartes.isPending}
      destroyOnHidden
    >
      {linhasPartes}
      <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
        {t("web.trips.edit_clients_help")}
      </Typography.Paragraph>
    </Modal>
  );

  const fazerNotas = () => {
    if (v && notasDe) gravarNotas.mutate({ vid: v.id, dono_id: notasDe.dono_id, notas: notasDe.texto }, { onSuccess: () => setNotasDe(null) });
  };
  const janelaNotas = isMobile ? (
    <Popup visible={!!notasDe} onMaskClick={() => setNotasDe(null)} bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16 }}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>{notasDe?.cliente}</div>
      <MTextArea
        rows={4}
        maxLength={1000}
        value={notasDe?.texto ?? ""}
        onChange={(x) => setNotasDe((n) => n && { ...n, texto: x })}
        placeholder={t("web.trips.notes_ph")}
        style={{ border: "1px solid #ddd", borderRadius: 6, padding: 8 }}
      />
      <MButton block color="primary" loading={gravarNotas.isPending} style={{ marginTop: 12 }} onClick={fazerNotas}>
        {t("web.trips.save")}
      </MButton>
    </Popup>
  ) : (
    <Modal
      open={!!notasDe}
      title={`${t("web.trips.notes")} — ${notasDe?.cliente ?? ""}`}
      onCancel={() => setNotasDe(null)}
      onOk={fazerNotas}
      okText={t("web.trips.save")}
      cancelText={t("web.common.cancel")}
      confirmLoading={gravarNotas.isPending}
      destroyOnHidden
    >
      <Input.TextArea
        rows={4}
        maxLength={1000}
        showCount
        value={notasDe?.texto ?? ""}
        onChange={(e) => setNotasDe((n) => n && { ...n, texto: e.target.value })}
        placeholder={t("web.trips.notes_ph")}
      />
    </Modal>
  );

  if (carregando) return isMobile ? <DotLoading /> : <Card size="small" loading />;
  if (embutida)
    return (
      <div style={{ padding: isMobile ? 16 : 0 }}>
        {corpo}
        {acertarKm}
        {janelaPartes}
      {janelaNotas}
      </div>
    );
  return isMobile ? (
    <div style={{ background: "#fff", padding: 12, marginBottom: 8 }}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>
        <CarOutlined /> {titulo}
      </div>
      {corpo}
      {escolherCliente}
      {acertarKm}
      {janelaPartes}
      {janelaNotas}
    </div>
  ) : (
    <Card size="small" title={<Space><CarOutlined />{titulo}</Space>}>
      {corpo}
      {escolherCliente}
      {acertarKm}
      {janelaPartes}
      {janelaNotas}
    </Card>
  );
}
