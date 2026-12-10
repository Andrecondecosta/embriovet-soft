import { useEffect, useState } from "react";
import dayjs, { type Dayjs } from "dayjs";
import { Button, DatePicker, Flex, Input, Modal, Segmented, Space, Table, Tag, Typography } from "antd";
import { ActionSheet, Button as MButton, DotLoading, Input as MInput, List, Popup, SearchBar, Selector } from "antd-mobile";

import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { notifySuccess, useNotifyError } from "../../components/errors";
import { dataCurta } from "../../components/csv";
import { DataCampo } from "../../components/mobile";
import { FORMATO_DATA } from "../../components/datas";
import { localEmbriao, useEmbrioes, useSaidaEmbrioes, type EmbriaoCongelado } from "./api";

type TipoSaida = "enviado" | "descartado";
const FMT = "YYYY-MM-DD";

/** Estágio, grau e dia: "Blastocisto · G1 · D7". */
export function useQualidade() {
  const t = useT();
  return (e: EmbriaoCongelado) =>
    [e.estagio && t(`web.embryo.stage.${e.estagio}`), e.grau && `G${e.grau}`, e.dia_embriao && `D${e.dia_embriao}`].filter(Boolean).join(" · ") || "—";
}

/** Embriões nos contentores; escolhem-se uns para enviar/devolver ou descartar. */
export function StockEmbrioes() {
  const t = useT();
  const isMobile = useIsMobile();
  const qualidade = useQualidade();
  const [todos, setTodos] = useState(false);
  const [texto, setTexto] = useState("");
  const [sel, setSel] = useState<number[]>([]);
  const [saida, setSaida] = useState<{ tipo: TipoSaida; ids: number[] } | null>(null);
  const [acoes, setAcoes] = useState<EmbriaoCongelado | null>(null);
  const q = useEmbrioes(todos);
  const procura = texto.trim().toLowerCase();
  const lista = (q.data ?? []).filter(
    (e) => !procura || [e.mae, e.pai, e.proprietario, e.contentor, e.origem].some((x) => (x ?? "").toLowerCase().includes(procura)),
  );
  const nome = (e: EmbriaoCongelado) => `${e.mae} × ${e.pai ?? "—"}`;
  const estado = (e: EmbriaoCongelado) =>
    e.estado === "congelado"
      ? t("web.embryo.state.frozen")
      : e.estado === "inovulado"
        ? t("web.embryo.state.inovulated", { name: e.receptora ?? "—", data: e.data_inovulacao ? dataCurta(e.data_inovulacao) : "—" })
        : t(`web.embryo.state.${e.estado}`, { data: e.data_saida ? dataCurta(e.data_saida) : "—", destino: e.saida_destino ?? e.saida_motivo ?? "" });
  const cor = { congelado: "cyan", inovulado: "purple", enviado: "blue", descartado: "default" } as const;
  const filtros = [
    { value: "congelados", label: t("web.embryo.filter.frozen") },
    { value: "todos", label: t("web.embryo.filter.all") },
  ];
  const fim = () => {
    setSaida(null);
    setSel([]);
  };

  if (isMobile)
    return (
      <>
        <div style={{ padding: "8px 12px", background: "#fff" }}>
          <SearchBar value={texto} onChange={setTexto} placeholder={t("web.embryo.filter.search")} />
          <Selector
            style={{ marginTop: 8 }}
            columns={2}
            showCheckMark={false}
            options={filtros}
            value={[todos ? "todos" : "congelados"]}
            onChange={(v) => v[0] && setTodos(v[0] === "todos")}
          />
        </div>
        {!q.data ? (
          <div style={{ textAlign: "center", padding: 48 }}>
            <DotLoading color="primary" />
          </div>
        ) : (
          <List header={`${t("web.embryo.tab")} (${lista.length})`}>
            {lista.map((e) => (
              <List.Item
                key={e.id}
                arrow={e.estado === "congelado"}
                onClick={e.estado === "congelado" ? () => setAcoes(e) : undefined}
                description={
                  <>
                    <div>{[e.proprietario, localEmbriao(e), qualidade(e)].filter(Boolean).join(" · ")}</div>
                    <div>{[e.origem, `${t("web.embryo.arrived_on")} ${e.data_entrada ? dataCurta(e.data_entrada) : "—"}`, todos && estado(e)].filter(Boolean).join(" · ")}</div>
                  </>
                }
              >
                {nome(e)}
              </List.Item>
            ))}
            {!lista.length && (
              <List.Item>
                <span style={{ color: "#999" }}>{t("web.embryo.none_frozen")}</span>
              </List.Item>
            )}
          </List>
        )}
        <ActionSheet
          visible={!!acoes}
          onClose={() => setAcoes(null)}
          cancelText={t("web.common.cancel")}
          actions={[
            { key: "enviado", text: t("web.embryo.send") },
            { key: "descartado", text: t("web.embryo.discard"), danger: true },
          ]}
          onAction={(a) => {
            if (acoes) setSaida({ tipo: a.key as TipoSaida, ids: [acoes.id] });
            setAcoes(null);
          }}
        />
        <Saida saida={saida} onClose={fim} />
      </>
    );

  const escolhidos = lista.filter((e) => sel.includes(e.id) && e.estado === "congelado").map((e) => e.id);
  return (
    <>
      <Flex justify="space-between" wrap gap={8} style={{ marginBottom: 12 }}>
        <Space wrap>
          <Input.Search allowClear style={{ width: 280 }} placeholder={t("web.embryo.filter.search")} value={texto} onChange={(e) => setTexto(e.target.value)} />
          <Segmented options={filtros} value={todos ? "todos" : "congelados"} onChange={(v) => setTodos(v === "todos")} />
        </Space>
        <Space>
          <Button disabled={!escolhidos.length} onClick={() => setSaida({ tipo: "enviado", ids: escolhidos })}>
            {t("web.embryo.send")} {escolhidos.length > 0 && `(${escolhidos.length})`}
          </Button>
          <Button danger disabled={!escolhidos.length} onClick={() => setSaida({ tipo: "descartado", ids: escolhidos })}>
            {t("web.embryo.discard")} {escolhidos.length > 0 && `(${escolhidos.length})`}
          </Button>
        </Space>
      </Flex>
      <Table<EmbriaoCongelado>
        size="small"
        rowKey="id"
        loading={q.isFetching}
        dataSource={lista}
        pagination={{ defaultPageSize: 50, showSizeChanger: true, hideOnSinglePage: true }}
        locale={{ emptyText: t("web.embryo.none_frozen") }}
        rowSelection={{
          selectedRowKeys: sel,
          onChange: (k) => setSel(k as number[]),
          getCheckboxProps: (e) => ({ disabled: e.estado !== "congelado" }),
        }}
        columns={[
          {
            title: t("web.embryo.embryo"),
            key: "nome",
            sorter: (a, b) => nome(a).localeCompare(nome(b)),
            render: (_, e) => <Typography.Text strong>{nome(e)}</Typography.Text>,
          },
          {
            title: t("web.dashboard.owner"),
            dataIndex: "proprietario",
            sorter: (a, b) => (a.proprietario ?? "").localeCompare(b.proprietario ?? ""),
            render: (v: string | null) => v ?? "—",
          },
          { title: t("web.embryo.quality"), key: "q", render: (_, e) => qualidade(e) },
          { title: t("web.embryo.location"), key: "local", render: (_, e) => localEmbriao(e) },
          { title: t("web.embryo.origin"), dataIndex: "origem", render: (v: string | null) => v ?? "—" },
          {
            title: t("web.embryo.frozen_on"),
            dataIndex: "data_congelacao",
            width: 110,
            sorter: (a, b) => a.data_congelacao.localeCompare(b.data_congelacao),
            render: (v: string) => dataCurta(v),
          },
          {
            title: t("web.embryo.arrived_on"),
            dataIndex: "data_entrada",
            width: 110,
            sorter: (a, b) => (a.data_entrada ?? "").localeCompare(b.data_entrada ?? ""),
            render: (v: string | null) => (v ? dataCurta(v) : "—"),
          },
          {
            title: t("web.daily.mares.col.state"),
            key: "estado",
            render: (_, e) => <Tag color={cor[e.estado]}>{estado(e)}</Tag>,
          },
        ]}
      />
      <Saida saida={saida} onClose={fim} />
    </>
  );
}

/** Enviar/devolver (a quem) ou descartar (porquê), num dia (hoje por omissão). */
function Saida({ saida, onClose }: { saida: { tipo: TipoSaida; ids: number[] } | null; onClose: () => void }) {
  const t = useT();
  const isMobile = useIsMobile();
  const notifyError = useNotifyError();
  const gravar = useSaidaEmbrioes();
  const [texto, setTexto] = useState("");
  const [dia, setDia] = useState(dayjs().format(FMT));
  useEffect(() => {
    if (!saida) return;
    setTexto("");
    setDia(dayjs().format(FMT));
  }, [saida]);
  if (!saida) return null;
  const enviar = saida.tipo === "enviado";
  const ok = async () => {
    try {
      await gravar.mutateAsync({ ids: saida.ids, tipo: saida.tipo, data: dia, ...(enviar ? { destino: texto } : { motivo: texto }) });
      notifySuccess(t(enviar ? "web.embryo.sent" : "web.embryo.discarded", { n: saida.ids.length }));
      onClose();
    } catch (err) {
      notifyError(err);
    }
  };
  const titulo = `${t(enviar ? "web.embryo.send" : "web.embryo.discard")} (${saida.ids.length})`;
  const rotulo = t(enviar ? "web.embryo.destination" : "web.embryo.reason");

  if (isMobile)
    return (
      <Popup visible onMaskClick={onClose} bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16, paddingBottom: "calc(16px + env(safe-area-inset-bottom))" }}>
        <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 8 }}>{titulo}</div>
        <List style={{ margin: "0 -16px" }}>
          <List.Item title={rotulo}>
            <MInput value={texto} onChange={setTexto} clearable />
          </List.Item>
          <List.Item title={t("web.embryo.exit_day")}>
            <DataCampo value={dia} onChange={(v) => v && setDia(v)} max={new Date()} />
          </List.Item>
        </List>
        <MButton block color={enviar ? "primary" : "danger"} disabled={!texto.trim()} loading={gravar.isPending} style={{ marginTop: 12 }} onClick={ok}>
          {titulo}
        </MButton>
      </Popup>
    );

  return (
    <Modal
      open
      title={titulo}
      onCancel={onClose}
      onOk={ok}
      okText={titulo}
      okButtonProps={{ disabled: !texto.trim(), danger: !enviar }}
      cancelText={t("web.common.cancel")}
      confirmLoading={gravar.isPending}
      destroyOnHidden
    >
      <Flex vertical gap={12}>
        <div>
          <Typography.Text type="secondary">{rotulo}</Typography.Text>
          <Input style={{ marginTop: 4 }} value={texto} maxLength={enviar ? 200 : 500} onChange={(e) => setTexto(e.target.value)} autoFocus />
        </div>
        <div>
          <Typography.Text type="secondary">{t("web.embryo.exit_day")}</Typography.Text>
          <DatePicker
            format={FORMATO_DATA}
            allowClear={false}
            style={{ width: "100%", marginTop: 4 }}
            value={dayjs(dia)}
            disabledDate={(d: Dayjs) => d.isAfter(dayjs(), "day")}
            onChange={(d) => d && setDia(d.format(FMT))}
          />
        </div>
      </Flex>
    </Modal>
  );
}
