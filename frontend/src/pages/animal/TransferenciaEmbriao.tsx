import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs, { type Dayjs } from "dayjs";
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Descriptions,
  Flex,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Button as MButton, DotLoading, ErrorBlock, List, Popup, SearchBar, Stepper, Dialog } from "antd-mobile";

import { api } from "../../api/client";
import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { notifySuccess, useErrorMessage, useNotifyError } from "../../components/errors";
import { dataCurta } from "../../components/csv";
import { DataCampo } from "../../components/mobile";
import { FORMATO_DATA } from "../../components/datas";
import { TagReprodutivo, useEstadoReprodutivo, type Repro } from "../../components/EstadoReprodutivo";
import { useResumo } from "./RegistoClinico";
import { ProximaConsulta } from "./ProximaConsulta";

interface Dadora {
  id: number;
  nome: string;
  proprietario: string | null;
  inseminacao: { ref: string; data: string; garanhao: string | null } | null;
  ovulacao: string | null;
  tarefa: { id: number; data: string } | null;
}
interface Receptora {
  id: number;
  nome: string;
  proprietario: string | null;
  em_aberto: string | null;
  ultimo_registo: string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ultimo_exame: any;
  ovulacao: string | null;
  dias_ovulacao: number | null;
  repro: Repro | null;
}
interface Escolha {
  receptora: Receptora;
  data: string;
}

const FMT = "YYYY-MM-DD";
// DG da receptora sugerido 6 dias depois da transferência (o embrião faz ~14 dias).
const DIAS_DG = 6;
// Sincronia: a receptora ovulou entre 1 dia antes e 3 dias depois da dadora.
const SINC = { antes: 1, depois: 3 };

/**
 * Transferência de embrião: a dadora (o embrião, mãe × pai) em cima e as
 * receptoras ativas com o resumo clínico. Toca-se numa receptora e escolhe-se
 * o dia do diagnóstico; grava-se (com os embriões a congelar) ou "sem
 * embrião". A seguir marca-se a próxima consulta da dadora.
 */
export function TransferenciaEmbriao() {
  const t = useT();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const errorMessage = useErrorMessage();
  const notifyError = useNotifyError();
  const queryClient = useQueryClient();
  const id = Number(useParams().id);
  const q = useQuery({
    queryKey: ["animal", id, "transferencia"],
    queryFn: () => api<{ dadora: Dadora; receptoras: Receptora[] }>(`/animais/${id}/transferencia`),
  });
  const resumo = useResumo();
  const estadoRepro = useEstadoReprodutivo();
  const [texto, setTexto] = useState("");
  // Receptora a escolher (abre o calendário) e a escolhida (normalmente só uma).
  const [aEscolher, setAEscolher] = useState<Receptora | null>(null);
  const [dataDg, setDataDg] = useState<string | null>(null);
  const [escolha, setEscolha] = useState<Escolha | null>(null);
  const [congelados, setCongelados] = useState(0);
  const [proxima, setProxima] = useState(false);

  const gravar = useMutation({
    mutationFn: (transferido: boolean) =>
      api(`/animais/${id}/transferencia`, "POST", {
        transferido,
        congelados,
        embrioes: transferido && escolha ? [{ receptora_id: escolha.receptora.id, data_diagnostico: escolha.data }] : [],
      }),
    onSuccess: (_, transferido) => {
      for (const k of [["animal"], ["animais"], ["trabalho"], ["dashboard"], ["estadias"]]) queryClient.invalidateQueries({ queryKey: k });
      notifySuccess(transferido ? t("web.embryo.saved", { name: escolha?.receptora.nome ?? "" }) : t("web.embryo.saved_none"));
      // A seguir, a próxima consulta da dadora.
      setProxima(true);
    },
    onError: notifyError,
  });

  if (q.isError)
    return isMobile ? (
      <ErrorBlock status="default" title={errorMessage(q.error)} description="" />
    ) : (
      <Alert type="error" showIcon title={errorMessage(q.error)} />
    );
  if (!q.data)
    return isMobile ? (
      <div style={{ textAlign: "center", padding: 48 }}>
        <DotLoading color="primary" />
      </div>
    ) : (
      <Spin style={{ display: "block", margin: 48 }} />
    );

  const { dadora, receptoras } = q.data;
  const ins = dadora.inseminacao;
  const embriao = ins ? `${dadora.nome} × ${ins.garanhao ?? "—"}` : null;
  const diasDadora = dadora.ovulacao ? dayjs().startOf("day").diff(dayjs(dadora.ovulacao), "day") : null;
  const sincronizada = (r: Receptora) =>
    diasDadora !== null && r.dias_ovulacao !== null && r.dias_ovulacao >= diasDadora - SINC.depois && r.dias_ovulacao <= diasDadora + SINC.antes;
  const procura = texto.trim().toLowerCase();
  const lista = receptoras.filter((r) => !procura || r.nome.toLowerCase().includes(procura) || (r.proprietario ?? "").toLowerCase().includes(procura));
  const exame = (r: Receptora) =>
    r.ultimo_exame
      ? (["OE", "OD", "UT"] as const)
          .map((f) => resumo(r.ultimo_exame, f) && `${f}: ${resumo(r.ultimo_exame, f)}`)
          .filter(Boolean)
          .join(" · ") || "—"
      : "—";
  const abrir = (r: Receptora) => {
    setAEscolher(r);
    setDataDg(escolha?.receptora.id === r.id ? escolha.data : dayjs().add(DIAS_DG, "day").format(FMT));
  };
  const confirmarEscolha = () => {
    if (aEscolher && dataDg) setEscolha({ receptora: aEscolher, data: dataDg });
    setAEscolher(null);
  };
  const amanha = dayjs().add(1, "day").startOf("day");
  const fecharProxima = () => {
    setProxima(false);
    navigate(`/animais/${id}?tab=diario`, { replace: true });
  };
  const diasTexto = (r: Receptora) => (r.dias_ovulacao === null ? "—" : t("web.embryo.days_ago", { n: r.dias_ovulacao }));
  const semInseminacao = !ins && <Alert type="warning" showIcon title={t("web.embryo.error.no_insemination")} />;
  const textoEscolha = escolha && t("web.embryo.chosen", { name: escolha.receptora.nome, data: dayjs(escolha.data).format("DD/MM/YYYY") });
  const proximaConsulta = <ProximaConsulta animalId={dadora.id} nome={dadora.nome} aberto={proxima} onClose={fecharProxima} />;

  if (isMobile)
    return (
      <>
        <List header={t("web.embryo.title", { name: dadora.nome })}>
          <List.Item extra={embriao ?? "—"}>{t("web.embryo.embryo")}</List.Item>
          <List.Item extra={ins ? dataCurta(ins.data) : "—"}>{t("web.embryo.insemination")}</List.Item>
          <List.Item extra={dadora.ovulacao ? dataCurta(dadora.ovulacao) : "—"}>{t("web.embryo.ovulation")}</List.Item>
        </List>
        {semInseminacao}
        <div style={{ padding: "8px 12px", background: "#fff" }}>
          <SearchBar value={texto} onChange={setTexto} placeholder={t("web.daily.mares.filter")} />
        </div>
        <List header={`${t("web.embryo.recipients")} (${lista.length})`}>
          {lista.map((r) => (
            <List.Item
              key={r.id}
              arrow
              onClick={() => abrir(r)}
              style={escolha?.receptora.id === r.id ? { background: "#f9f0ff" } : undefined}
              description={
                <>
                  <div>
                    {[r.proprietario, `${t("web.embryo.col.ovulation")}: ${diasTexto(r)}`, estadoRepro(r.repro)?.texto].filter(Boolean).join(" · ")}
                  </div>
                  <div>{exame(r)}</div>
                </>
              }
            >
              {r.nome} {sincronizada(r) && <span style={{ color: "#389e0d", fontSize: 12 }}>● {t("web.embryo.in_sync")}</span>}
            </List.Item>
          ))}
          {!lista.length && (
            <List.Item>
              <span style={{ color: "#999" }}>{t("web.embryo.no_recipients")}</span>
            </List.Item>
          )}
        </List>
        <List>
          <List.Item extra={<Stepper min={0} max={50} value={congelados} onChange={(v) => setCongelados(v ?? 0)} />}>{t("web.embryo.frozen")}</List.Item>
        </List>
        <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          {textoEscolha && <div style={{ color: "#722ed1", fontWeight: 600 }}>{textoEscolha}</div>}
          <MButton block color="primary" disabled={!escolha || !ins} loading={gravar.isPending && gravar.variables} onClick={() => gravar.mutate(true)}>
            {t("web.embryo.save")}
          </MButton>
          <MButton
            block
            color="danger"
            fill="outline"
            disabled={!ins}
            loading={gravar.isPending && !gravar.variables}
            onClick={() =>
              void Dialog.confirm({
                content: t("web.embryo.none_confirm"),
                confirmText: t("web.embryo.none"),
                cancelText: t("web.common.cancel"),
                onConfirm: () => gravar.mutate(false),
              })
            }
          >
            {t("web.embryo.none")}
          </MButton>
        </div>
        <div style={{ height: 72 }} />
        <Popup
          visible={!!aEscolher}
          onMaskClick={() => setAEscolher(null)}
          bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16, paddingBottom: "calc(16px + env(safe-area-inset-bottom))" }}
        >
          <div style={{ fontWeight: 600, fontSize: 16 }}>{aEscolher?.nome}</div>
          <div style={{ fontSize: 13, color: "#999", margin: "10px 0 6px" }}>{t("web.embryo.dg_day")}</div>
          <DataCampo value={dataDg} onChange={setDataDg} min={amanha.toDate()} />
          <MButton block color="primary" disabled={!dataDg} style={{ marginTop: 14 }} onClick={confirmarEscolha}>
            {t("web.embryo.choose")}
          </MButton>
        </Popup>
        {proximaConsulta}
      </>
    );

  return (
    <Flex vertical gap={12}>
      <Card
        size="small"
        title={
          <Space>
            <Button type="link" icon={<ArrowLeftOutlined />} onClick={() => navigate(-1)} style={{ paddingInline: 0 }} />
            {t("web.embryo.title", { name: dadora.nome })}
          </Space>
        }
      >
        <Descriptions size="small" column={4}>
          <Descriptions.Item label={t("web.embryo.embryo")}>
            <Typography.Text strong>{embriao ?? "—"}</Typography.Text>
          </Descriptions.Item>
          <Descriptions.Item label={t("web.embryo.insemination")}>{ins ? dataCurta(ins.data) : "—"}</Descriptions.Item>
          <Descriptions.Item label={t("web.embryo.ovulation")}>{dadora.ovulacao ? dataCurta(dadora.ovulacao) : "—"}</Descriptions.Item>
          <Descriptions.Item label={t("web.dashboard.owner")}>{dadora.proprietario ?? "—"}</Descriptions.Item>
        </Descriptions>
        {semInseminacao}
      </Card>
      <Card
        size="small"
        title={`${t("web.embryo.recipients")} (${lista.length})`}
        extra={<Input.Search allowClear placeholder={t("web.daily.mares.filter")} style={{ width: 260 }} value={texto} onChange={(e) => setTexto(e.target.value)} />}
      >
        <Table<Receptora>
          size="small"
          rowKey="id"
          dataSource={lista}
          pagination={{ defaultPageSize: 50, hideOnSinglePage: true }}
          onRow={(r) => ({
            onClick: () => abrir(r),
            style: { cursor: "pointer", background: escolha?.receptora.id === r.id ? "#f9f0ff" : undefined },
          })}
          locale={{ emptyText: t("web.embryo.no_recipients") }}
          columns={[
            {
              title: t("web.embryo.col.recipient"),
              dataIndex: "nome",
              sorter: (a, b) => a.nome.localeCompare(b.nome),
              render: (v: string, r) => (
                <Space size={4}>
                  <Typography.Text strong>{v}</Typography.Text>
                  {escolha?.receptora.id === r.id && <Tag color="purple">{t("web.embryo.chosen_tag")}</Tag>}
                </Space>
              ),
            },
            { title: t("web.dashboard.owner"), dataIndex: "proprietario", render: (v: string | null) => v ?? "—" },
            {
              title: t("web.embryo.col.ovulation"),
              key: "ov",
              width: 150,
              sorter: (a, b) => (a.dias_ovulacao ?? 999) - (b.dias_ovulacao ?? 999),
              render: (_, r) => (sincronizada(r) ? <Tag color="green">{diasTexto(r)}</Tag> : diasTexto(r)),
            },
            { title: t("web.embryo.col.exam"), key: "exame", render: (_, r) => exame(r) },
            {
              title: t("web.daily.mares.col.last"),
              dataIndex: "ultimo_registo",
              width: 120,
              render: (v: string | null) => (v ? dataCurta(v) : "—"),
            },
            { title: t("web.daily.mares.col.state"), key: "repro", render: (_, r) => <TagReprodutivo r={r.repro} /> },
          ]}
        />
      </Card>
      <Card size="small">
        <Flex justify="space-between" align="center" wrap gap={12}>
          <Space size={16} wrap>
            {textoEscolha ? <Typography.Text strong style={{ color: "#722ed1" }}>{textoEscolha}</Typography.Text> : <Typography.Text type="secondary">{t("web.embryo.pick_hint")}</Typography.Text>}
            <Space>
              <Typography.Text type="secondary">{t("web.embryo.frozen")}</Typography.Text>
              <InputNumber min={0} max={50} value={congelados} onChange={(v) => setCongelados(v ?? 0)} style={{ width: 80 }} />
            </Space>
          </Space>
          <Space>
            <Popconfirm title={t("web.embryo.none_confirm")} okText={t("web.embryo.none")} cancelText={t("web.common.cancel")} onConfirm={() => gravar.mutate(false)}>
              <Button danger disabled={!ins} loading={gravar.isPending && !gravar.variables}>
                {t("web.embryo.none")}
              </Button>
            </Popconfirm>
            <Button type="primary" disabled={!escolha || !ins} loading={gravar.isPending && gravar.variables} onClick={() => gravar.mutate(true)}>
              {t("web.embryo.save")}
            </Button>
          </Space>
        </Flex>
      </Card>
      <Modal
        open={!!aEscolher}
        title={aEscolher?.nome}
        onCancel={() => setAEscolher(null)}
        onOk={confirmarEscolha}
        okText={t("web.embryo.choose")}
        cancelText={t("web.common.cancel")}
        okButtonProps={{ disabled: !dataDg }}
        width={400}
        destroyOnHidden
      >
        <Typography.Text type="secondary">{t("web.embryo.dg_day")}</Typography.Text>
        <DatePicker
          format={FORMATO_DATA}
          allowClear={false}
          style={{ width: "100%", marginTop: 4 }}
          value={dataDg ? dayjs(dataDg) : null}
          disabledDate={(d: Dayjs) => d.isBefore(amanha, "day")}
          onChange={(d) => setDataDg(d ? d.format(FMT) : null)}
        />
      </Modal>
      {proximaConsulta}
    </Flex>
  );
}
