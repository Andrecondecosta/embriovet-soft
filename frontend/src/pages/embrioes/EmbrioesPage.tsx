import { useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { Button, Card, Table, Tag, Tabs } from "antd";
import { PlusOutlined } from "@ant-design/icons";
import { CapsuleTabs, DotLoading, FloatingBubble, List } from "antd-mobile";
import { AddOutline } from "antd-mobile-icons";

import { useT } from "../../i18n/I18n";
import { PageHeader } from "../../components/ds";
import { useIsMobile } from "../../components/responsive";
import { dataCurta } from "../../components/csv";
import { StockEmbrioes } from "./StockEmbrioes";
import { ReceberEmbrioes } from "./ReceberEmbrioes";
import { useMovimentosEmbrioes, type Movimento } from "./api";

const TABS = [
  { id: "stock", label: "web.embryo.tab_stock" },
  { id: "movimentos", label: "web.embryo.tab_moves" },
];
const COR = { congelado: "cyan", recebido: "green", inovulado: "purple", enviado: "blue", descartado: "default" } as const;

/**
 * Embriões: os congelados nos contentores (Stock), as entradas e saídas
 * (Movimentos) e "Receber embriões" de fora. O mapa dos contentores é o do
 * Stock de sémen (os mesmos contentores).
 */
export function EmbrioesPage() {
  const t = useT();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { tab } = useParams();
  const [receber, setReceber] = useState(false);
  if (!tab || !TABS.some((x) => x.id === tab)) return <Navigate to="/embrioes/stock" replace />;
  const conteudo = (id: string) => (id === "stock" ? <StockEmbrioes /> : <Movimentos />);
  const formulario = <ReceberEmbrioes aberto={receber} onClose={() => setReceber(false)} />;

  if (isMobile)
    return (
      <>
        <CapsuleTabs activeKey={tab} onChange={(v) => navigate(`/embrioes/${v}`)} style={{ background: "#fff" }}>
          {TABS.map((x) => (
            <CapsuleTabs.Tab key={x.id} title={t(x.label)} />
          ))}
        </CapsuleTabs>
        {conteudo(tab)}
        <div style={{ height: 72 }} />
        <FloatingBubble
          style={
            {
              "--initial-position-bottom": "calc(72px + env(safe-area-inset-bottom))",
              "--initial-position-right": "16px",
              "--edge-distance": "16px",
              "--size": "52px",
            } as React.CSSProperties
          }
          onClick={() => setReceber(true)}
        >
          <AddOutline fontSize={26} />
        </FloatingBubble>
        {formulario}
      </>
    );

  return (
    <Card size="small">
      <PageHeader
        titulo={t("web.nav.embrioes")}
        acoes={
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setReceber(true)}>
            {t("web.embryo.receive")}
          </Button>
        }
      />
      <Tabs
        activeKey={tab}
        onChange={(v) => navigate(`/embrioes/${v}`)}
        destroyOnHidden
        items={TABS.map((x) => ({ key: x.id, label: t(x.label), children: conteudo(x.id) }))}
      />
      {formulario}
    </Card>
  );
}

/** Entradas (congelados aqui, recebidos) e saídas (inovulação, envio, descarte). */
function Movimentos() {
  const t = useT();
  const isMobile = useIsMobile();
  const q = useMovimentosEmbrioes();
  const nome = (m: Movimento) => `${m.mae} × ${m.pai ?? "—"}`;
  const tipo = (m: Movimento) => t(`web.embryo.move.${m.tipo}`);

  if (isMobile)
    return !q.data ? (
      <div style={{ textAlign: "center", padding: 48 }}>
        <DotLoading color="primary" />
      </div>
    ) : (
      <List>
        {q.data.map((m, i) => (
          <List.Item
            key={i}
            extra={m.data ? dataCurta(m.data) : "—"}
            description={[tipo(m), m.detalhe, m.proprietario, m.local].filter(Boolean).join(" · ")}
          >
            {nome(m)}
          </List.Item>
        ))}
        {!q.data.length && (
          <List.Item>
            <span style={{ color: "#999" }}>{t("web.embryo.no_moves")}</span>
          </List.Item>
        )}
      </List>
    );

  return (
    <Table<Movimento>
      size="small"
      rowKey={(m) => `${m.embriao_id}-${m.tipo}`}
      loading={q.isFetching}
      dataSource={q.data ?? []}
      pagination={{ defaultPageSize: 50, showSizeChanger: true, hideOnSinglePage: true }}
      locale={{ emptyText: t("web.embryo.no_moves") }}
      columns={[
        { title: t("web.animal.col.date"), dataIndex: "data", width: 110, render: (v: string | null) => (v ? dataCurta(v) : "—") },
        { title: t("web.embryo.move_type"), key: "tipo", width: 150, render: (_, m) => <Tag color={COR[m.tipo]}>{tipo(m)}</Tag> },
        { title: t("web.embryo.embryo"), key: "nome", render: (_, m) => nome(m) },
        { title: t("web.embryo.move_detail"), dataIndex: "detalhe", render: (v: string | null) => v ?? "—" },
        { title: t("web.dashboard.owner"), dataIndex: "proprietario", render: (v: string | null) => v ?? "—" },
        { title: t("web.embryo.location"), dataIndex: "local" },
        { title: t("web.registo.user"), dataIndex: "utilizador", width: 110, render: (v: string | null) => v ?? "—" },
      ]}
    />
  );
}
