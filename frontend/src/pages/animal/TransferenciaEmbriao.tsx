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
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import { ArrowLeftOutlined, DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { Button as MButton, Dialog, DotLoading, ErrorBlock, List, Popup, SearchBar, Selector } from "antd-mobile";

import { api } from "../../api/client";
import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { notifySuccess, useErrorMessage, useNotifyError } from "../../components/errors";
import { dataCurta } from "../../components/csv";
import { DataCampo, SeletorPesquisa } from "../../components/mobile";
import { FORMATO_DATA } from "../../components/datas";
import { TagReprodutivo, useEstadoReprodutivo, type Repro } from "../../components/EstadoReprodutivo";
import { useOpcoes } from "../stock/api";
import { ESTAGIOS, type Estagio } from "../embrioes/api";
import { useResumo } from "./RegistoClinico";
import { ProximaConsulta } from "./ProximaConsulta";

interface Dadora {
  id: number;
  nome: string;
  dono_id: number | null;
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
  dono_id: number | null;
  estagio: Estagio | null;
  grau: number | null;
}
/** Um embrião a congelar: de quem é, onde fica no contentor, estágio e grau. */
interface Congelado {
  dono_id: number | null;
  contentor_id: number | null;
  canister: number | null;
  andar: 1 | 2;
  estagio: Estagio | null;
  grau: number | null;
}

const FMT = "YYYY-MM-DD";
// DG da receptora sugerido 6 dias depois da transferência (o embrião faz ~14 dias).
const DIAS_DG = 6;
// Sincronia: a receptora ovulou entre 1 dia antes e 3 dias depois da dadora.
const SINC = { antes: 1, depois: 3 };
const CANISTERS = Array.from({ length: 10 }, (_, i) => i + 1);

/**
 * Transferência de embrião: a dadora (o embrião, mãe × pai) em cima e as
 * receptoras ativas com o resumo clínico. Toca-se numa receptora e escolhe-se
 * o dia do diagnóstico e o proprietário do embrião; os outros embriões podem
 * congelar-se (cada um com proprietário e lugar no contentor). Sem nada,
 * "sem embrião". A seguir marca-se a próxima consulta da dadora.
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
  const donos = useOpcoes("proprietarios", true);
  const contentores = useOpcoes("contentores", true);
  const resumo = useResumo();
  const estadoRepro = useEstadoReprodutivo();
  const [texto, setTexto] = useState("");
  // Receptora a escolher (abre o calendário) e a escolhida (normalmente só uma).
  const [aEscolher, setAEscolher] = useState<Receptora | null>(null);
  const [dataDg, setDataDg] = useState<string | null>(null);
  const [donoEmbriao, setDonoEmbriao] = useState<number | null>(null);
  const [estagio, setEstagio] = useState<Estagio | null>(null);
  const [grau, setGrau] = useState<number | null>(null);
  const [escolha, setEscolha] = useState<Escolha | null>(null);
  const [congelados, setCongelados] = useState<Congelado[]>([]);
  const [proxima, setProxima] = useState(false);

  const gravar = useMutation({
    mutationFn: () =>
      api(`/animais/${id}/transferencia`, "POST", {
        embrioes: escolha
          ? [{ receptora_id: escolha.receptora.id, data_diagnostico: escolha.data, dono_id: escolha.dono_id, estagio: escolha.estagio, grau: escolha.grau }]
          : [],
        congelados,
      }),
    onSuccess: () => {
      for (const k of [["animal"], ["animais"], ["trabalho"], ["dashboard"], ["estadias"], ["mapa"], ["embrioes"]])
        queryClient.invalidateQueries({ queryKey: k });
      notifySuccess(
        escolha
          ? t("web.embryo.saved", { name: escolha.receptora.nome })
          : congelados.length
            ? t("web.embryo.saved_frozen", { n: congelados.length })
            : t("web.embryo.saved_none"),
      );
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
    const mesma = escolha?.receptora.id === r.id;
    setDataDg(mesma ? escolha.data : dayjs().add(DIAS_DG, "day").format(FMT));
    setDonoEmbriao(mesma ? escolha.dono_id : dadora.dono_id);
    setEstagio(mesma ? escolha.estagio : null);
    setGrau(mesma ? escolha.grau : null);
  };
  const confirmarEscolha = () => {
    if (aEscolher && dataDg) setEscolha({ receptora: aEscolher, data: dataDg, dono_id: donoEmbriao, estagio, grau });
    setAEscolher(null);
  };
  const amanha = dayjs().add(1, "day").startOf("day");
  const fecharProxima = () => {
    setProxima(false);
    navigate(`/animais/${id}?tab=diario`, { replace: true });
  };
  const opcoesDonos = (donos.data ?? []).map((d) => ({ value: d.id, label: d.nome }));
  const opcoesContentores = (contentores.data ?? []).map((c) => ({ value: c.id, label: c.nome }));
  const nomeDono = (did: number | null) => (donos.data ?? []).find((d) => d.id === did)?.nome ?? "—";
  const novoCongelado = () =>
    setCongelados((cs) => [
      ...cs,
      { ...(cs[cs.length - 1] ?? { contentor_id: null, canister: null, andar: 1, estagio: null, grau: null }), dono_id: dadora.dono_id },
    ]);
  const mudarCongelado = (i: number, x: Partial<Congelado>) => setCongelados((cs) => cs.map((c, j) => (j === i ? { ...c, ...x } : c)));
  const tirarCongelado = (i: number) => setCongelados((cs) => cs.filter((_, j) => j !== i));
  const congeladosOk = congelados.every((c) => c.dono_id && c.contentor_id && c.canister);
  const podeGravar = !!ins && (!!escolha || congelados.length > 0) && congeladosOk;
  const diasTexto = (r: Receptora) => (r.dias_ovulacao === null ? "—" : t("web.embryo.days_ago", { n: r.dias_ovulacao }));
  const semInseminacao = !ins && <Alert type="warning" showIcon title={t("web.embryo.error.no_insemination")} />;
  const opcoesEstagio = ESTAGIOS.map((e) => ({ value: e, label: t(`web.embryo.stage.${e}`) }));
  const opcoesGrau = [1, 2, 3, 4].map((n) => ({ value: n, label: `G${n}` }));
  const qualidade = (x: { estagio: Estagio | null; grau: number | null }) =>
    [x.estagio && t(`web.embryo.stage.${x.estagio}`), x.grau && `G${x.grau}`].filter(Boolean).join(" ");
  const textoEscolha =
    escolha &&
    [t("web.embryo.chosen", { name: escolha.receptora.nome, data: dayjs(escolha.data).format("DD/MM/YYYY") }), qualidade(escolha), nomeDono(escolha.dono_id)]
      .filter(Boolean)
      .join(" · ");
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
        <List header={`${t("web.embryo.frozen")} (${congelados.length})`}>
          {congelados.map((c, i) => (
            <List.Item key={i} extra={<a style={{ color: "var(--adm-color-danger)" }} onClick={() => tirarCongelado(i)}>{t("btn.delete")}</a>}>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingRight: 8 }}>
                <SeletorPesquisa<number>
                  titulo={t("web.dashboard.owner")}
                  value={c.dono_id}
                  onChange={(v) => mudarCongelado(i, { dono_id: v })}
                  opcoes={opcoesDonos}
                  placeholder={t("web.dashboard.owner")}
                />
                <SeletorPesquisa<number>
                  titulo={t("web.embryo.container")}
                  value={c.contentor_id}
                  onChange={(v) => mudarCongelado(i, { contentor_id: v })}
                  opcoes={opcoesContentores}
                  placeholder={t("web.embryo.container")}
                />
                <Selector
                  columns={5}
                  showCheckMark={false}
                  options={CANISTERS.map((n) => ({ value: n, label: `C${n}` }))}
                  value={c.canister ? [c.canister] : []}
                  onChange={(v) => v[0] && mudarCongelado(i, { canister: v[0] })}
                  style={{ "--padding": "6px 0" } as React.CSSProperties}
                />
                <Selector
                  columns={2}
                  showCheckMark={false}
                  options={[1, 2].map((n) => ({ value: n, label: t("web.embryo.floor", { n }) }))}
                  value={[c.andar]}
                  onChange={(v) => v[0] && mudarCongelado(i, { andar: v[0] as 1 | 2 })}
                />
                <Selector
                  columns={2}
                  options={opcoesEstagio}
                  value={c.estagio ? [c.estagio] : []}
                  onChange={(v) => mudarCongelado(i, { estagio: (v[0] as Estagio) ?? null })}
                />
                <Selector columns={4} options={opcoesGrau} value={c.grau ? [c.grau] : []} onChange={(v) => mudarCongelado(i, { grau: v[0] ?? null })} />
              </div>
            </List.Item>
          ))}
          <List.Item onClick={novoCongelado} prefix={<PlusOutlined />}>
            {t("web.embryo.add_frozen")}
          </List.Item>
        </List>
        <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          {textoEscolha && <div style={{ color: "#722ed1", fontWeight: 600 }}>{textoEscolha}</div>}
          <MButton block color="primary" disabled={!podeGravar} loading={gravar.isPending} onClick={() => gravar.mutate()}>
            {t("web.embryo.save")}
          </MButton>
          {!escolha && !congelados.length && (
            <MButton
              block
              color="danger"
              fill="outline"
              disabled={!ins}
              loading={gravar.isPending}
              onClick={() =>
                void Dialog.confirm({
                  content: t("web.embryo.none_confirm"),
                  confirmText: t("web.embryo.none"),
                  cancelText: t("web.common.cancel"),
                  onConfirm: () => gravar.mutate(),
                })
              }
            >
              {t("web.embryo.none")}
            </MButton>
          )}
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
          <div style={{ fontSize: 13, color: "#999", margin: "12px 0 6px" }}>{t("web.embryo.owner")}</div>
          <SeletorPesquisa<number>
            titulo={t("web.embryo.owner")}
            value={donoEmbriao}
            onChange={(v) => setDonoEmbriao(v ?? null)}
            opcoes={opcoesDonos}
            placeholder={t("web.dashboard.owner")}
          />
          <div style={{ fontSize: 13, color: "#999", margin: "12px 0 6px" }}>{t("web.embryo.stage_label")}</div>
          <Selector columns={2} options={opcoesEstagio} value={estagio ? [estagio] : []} onChange={(v) => setEstagio((v[0] as Estagio) ?? null)} />
          <div style={{ fontSize: 13, color: "#999", margin: "12px 0 6px" }}>{t("web.embryo.grade")}</div>
          <Selector columns={4} options={opcoesGrau} value={grau ? [grau] : []} onChange={(v) => setGrau(v[0] ?? null)} />
          <MButton block color="primary" disabled={!dataDg || !donoEmbriao} style={{ marginTop: 14 }} onClick={confirmarEscolha}>
            {t("web.embryo.choose")}
          </MButton>
          {escolha?.receptora.id === aEscolher?.id && (
            <MButton
              block
              fill="none"
              style={{ marginTop: 6 }}
              onClick={() => {
                setEscolha(null);
                setAEscolher(null);
              }}
            >
              {t("web.embryo.unchoose")}
            </MButton>
          )}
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
      <Card
        size="small"
        title={`${t("web.embryo.frozen")} (${congelados.length})`}
        extra={
          <Button size="small" icon={<PlusOutlined />} onClick={novoCongelado} disabled={!ins}>
            {t("web.embryo.add_frozen")}
          </Button>
        }
      >
        {!congelados.length ? (
          <Typography.Text type="secondary">{t("web.embryo.frozen_help")}</Typography.Text>
        ) : (
          <Flex vertical gap={8}>
            {congelados.map((c, i) => (
              <Space key={i} wrap>
                <Typography.Text type="secondary">#{i + 1}</Typography.Text>
                <Select
                  showSearch
                  optionFilterProp="label"
                  style={{ width: 220 }}
                  placeholder={t("web.dashboard.owner")}
                  value={c.dono_id}
                  onChange={(v) => mudarCongelado(i, { dono_id: v })}
                  options={opcoesDonos}
                />
                <Select
                  style={{ width: 140 }}
                  placeholder={t("web.embryo.container")}
                  value={c.contentor_id}
                  onChange={(v) => mudarCongelado(i, { contentor_id: v })}
                  options={opcoesContentores}
                />
                <Select
                  style={{ width: 100 }}
                  placeholder="Canister"
                  value={c.canister}
                  onChange={(v) => mudarCongelado(i, { canister: v })}
                  options={CANISTERS.map((n) => ({ value: n, label: `C${n}` }))}
                />
                <Segmented
                  value={c.andar}
                  onChange={(v) => mudarCongelado(i, { andar: v as 1 | 2 })}
                  options={[1, 2].map((n) => ({ value: n, label: t("web.embryo.floor", { n }) }))}
                />
                <Select
                  allowClear
                  style={{ width: 190 }}
                  placeholder={t("web.embryo.stage_label")}
                  value={c.estagio}
                  onChange={(v) => mudarCongelado(i, { estagio: v ?? null })}
                  options={opcoesEstagio}
                />
                <Select
                  allowClear
                  style={{ width: 90 }}
                  placeholder={t("web.embryo.grade")}
                  value={c.grau}
                  onChange={(v) => mudarCongelado(i, { grau: v ?? null })}
                  options={opcoesGrau}
                />
                <Button type="text" danger icon={<DeleteOutlined />} onClick={() => tirarCongelado(i)} />
              </Space>
            ))}
          </Flex>
        )}
      </Card>
      <Card size="small">
        <Flex justify="space-between" align="center" wrap gap={12}>
          {textoEscolha ? (
            <Typography.Text strong style={{ color: "#722ed1" }}>
              {textoEscolha}
            </Typography.Text>
          ) : (
            <Typography.Text type="secondary">{t("web.embryo.pick_hint")}</Typography.Text>
          )}
          <Space>
            {!escolha && !congelados.length && (
              <Popconfirm title={t("web.embryo.none_confirm")} okText={t("web.embryo.none")} cancelText={t("web.common.cancel")} onConfirm={() => gravar.mutate()}>
                <Button danger disabled={!ins} loading={gravar.isPending}>
                  {t("web.embryo.none")}
                </Button>
              </Popconfirm>
            )}
            <Button type="primary" disabled={!podeGravar} loading={gravar.isPending} onClick={() => gravar.mutate()}>
              {t("web.embryo.save")}
            </Button>
          </Space>
        </Flex>
      </Card>
      <Modal
        open={!!aEscolher}
        title={aEscolher?.nome}
        onCancel={() => setAEscolher(null)}
        width={420}
        destroyOnHidden
        footer={
          <Flex justify="space-between">
            {escolha?.receptora.id === aEscolher?.id ? (
              <Button
                type="link"
                danger
                style={{ paddingInline: 0 }}
                onClick={() => {
                  setEscolha(null);
                  setAEscolher(null);
                }}
              >
                {t("web.embryo.unchoose")}
              </Button>
            ) : (
              <span />
            )}
            <Space>
              <Button onClick={() => setAEscolher(null)}>{t("web.common.cancel")}</Button>
              <Button type="primary" disabled={!dataDg || !donoEmbriao} onClick={confirmarEscolha}>
                {t("web.embryo.choose")}
              </Button>
            </Space>
          </Flex>
        }
      >
        <Flex vertical gap={12}>
          <div>
            <Typography.Text type="secondary">{t("web.embryo.dg_day")}</Typography.Text>
            <DatePicker
              format={FORMATO_DATA}
              allowClear={false}
              style={{ width: "100%", marginTop: 4 }}
              value={dataDg ? dayjs(dataDg) : null}
              disabledDate={(d: Dayjs) => d.isBefore(amanha, "day")}
              onChange={(d) => setDataDg(d ? d.format(FMT) : null)}
            />
          </div>
          <div>
            <Typography.Text type="secondary">{t("web.embryo.owner")}</Typography.Text>
            <Select
              showSearch
              optionFilterProp="label"
              style={{ width: "100%", marginTop: 4 }}
              value={donoEmbriao}
              onChange={(v) => setDonoEmbriao(v ?? null)}
              options={opcoesDonos}
            />
          </div>
          <Flex gap={12}>
            <div style={{ flex: 1 }}>
              <Typography.Text type="secondary">{t("web.embryo.stage_label")}</Typography.Text>
              <Select allowClear style={{ width: "100%", marginTop: 4 }} value={estagio} onChange={(v) => setEstagio(v ?? null)} options={opcoesEstagio} />
            </div>
            <div>
              <Typography.Text type="secondary">{t("web.embryo.grade")}</Typography.Text>
              <Segmented
                style={{ display: "flex", marginTop: 4 }}
                value={grau ?? 0}
                onChange={(v) => setGrau(v ? Number(v) : null)}
                options={[{ value: 0, label: "—" }, ...opcoesGrau]}
              />
            </div>
          </Flex>
        </Flex>
      </Modal>
      {proximaConsulta}
    </Flex>
  );
}
