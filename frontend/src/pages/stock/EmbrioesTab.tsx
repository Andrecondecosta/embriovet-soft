import { useState } from "react";
import { Input, Segmented, Space, Table, Tag, Typography } from "antd";
import { DotLoading, List, SearchBar, Selector } from "antd-mobile";

import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { dataCurta } from "../../components/csv";
import { localEmbriao, useEmbrioes, type EmbriaoCongelado } from "../embrioes/api";

/** Embriões congelados nos contentores (e, se se pedir, os já inovulados). */
export function EmbrioesTab() {
  const t = useT();
  const isMobile = useIsMobile();
  const [todos, setTodos] = useState(false);
  const [texto, setTexto] = useState("");
  const q = useEmbrioes(todos);
  const procura = texto.trim().toLowerCase();
  const lista = (q.data ?? []).filter(
    (e) => !procura || [e.mae, e.pai, e.proprietario, e.contentor].some((x) => (x ?? "").toLowerCase().includes(procura)),
  );
  const nome = (e: EmbriaoCongelado) => `${e.mae} × ${e.pai ?? "—"}`;
  const estado = (e: EmbriaoCongelado) =>
    e.estado === "congelado"
      ? t("web.embryo.state.frozen")
      : t("web.embryo.state.inovulated", { name: e.receptora ?? "—", data: e.data_inovulacao ? dataCurta(e.data_inovulacao) : "—" });
  const filtros = [
    { value: "congelados", label: t("web.embryo.filter.frozen") },
    { value: "todos", label: t("web.embryo.filter.all") },
  ];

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
                description={[e.proprietario, localEmbriao(e), `${t("web.embryo.frozen_on")} ${dataCurta(e.data_congelacao)}`, todos && estado(e)]
                  .filter(Boolean)
                  .join(" · ")}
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
      </>
    );

  return (
    <>
      <Space style={{ marginBottom: 12 }} wrap>
        <Input.Search allowClear style={{ width: 280 }} placeholder={t("web.embryo.filter.search")} value={texto} onChange={(e) => setTexto(e.target.value)} />
        <Segmented options={filtros} value={todos ? "todos" : "congelados"} onChange={(v) => setTodos(v === "todos")} />
      </Space>
      <Table<EmbriaoCongelado>
        size="small"
        rowKey="id"
        loading={q.isFetching}
        dataSource={lista}
        pagination={{ defaultPageSize: 50, showSizeChanger: true, hideOnSinglePage: true }}
        locale={{ emptyText: t("web.embryo.none_frozen") }}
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
          { title: t("web.embryo.location"), key: "local", render: (_, e) => localEmbriao(e) },
          {
            title: t("web.embryo.frozen_on"),
            dataIndex: "data_congelacao",
            width: 130,
            sorter: (a, b) => a.data_congelacao.localeCompare(b.data_congelacao),
            render: (v: string) => dataCurta(v),
          },
          {
            title: t("web.daily.mares.col.state"),
            key: "estado",
            render: (_, e) => <Tag color={e.estado === "congelado" ? "cyan" : "purple"}>{estado(e)}</Tag>,
          },
        ]}
      />
    </>
  );
}
