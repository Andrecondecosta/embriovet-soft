import { useState } from "react";
import dayjs from "dayjs";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Input, Segmented, Space, Table, Tag, Typography } from "antd";
import { PlusOutlined } from "@ant-design/icons";
import { DotLoading, ErrorBlock, FloatingBubble, List, SearchBar, Selector, Tag as MTag } from "antd-mobile";
import { AddOutline } from "antd-mobile-icons";

import { api } from "../api/client";
import { useT } from "../i18n/I18n";
import { useIsMobile } from "../components/responsive";
import { useErrorMessage } from "../components/errors";
import { dataCurta } from "../components/csv";
import { TagReprodutivo, useEstadoReprodutivo, type Repro } from "../components/EstadoReprodutivo";
import { TagCiclo, useTextoCiclo, type Ciclo } from "../components/CicloReceptora";
import type { TipoRegisto } from "./estadias/api";
import { NovaEstadia } from "./estadias/NovaEstadia";
import { useResumo, type Dados } from "./animal/RegistoClinico";

// Todas as éguas e receptoras; tocar numa abre a ficha no Diário clínico.

interface Egua {
  id: number;
  nome: string;
  tipo: "egua" | "receptora";
  proprietario: string | null;
  em_aberto: TipoRegisto | null;
  ultimo_registo: string | null;
  /** A próxima consulta por fazer (pode estar em atraso). */
  proxima_consulta: string | null;
  repro: Repro | null;
  /** Receptora: dia do ciclo (D0 = ovulação). */
  ciclo?: Ciclo | null;
  /** Dados do último registo clínico (para o resumo do exame). */
  ultimo_exame: Dados | null;
}

const fechada = (e: Egua) => (e.em_aberto ? 0 : 1);

// Cores das etiquetas do computador (antd) no telemóvel (antd-mobile).
const COR_MOVEL: Record<string, string> = {
  blue: "#1677ff",
  green: "#389e0d",
  purple: "#722ed1",
  cyan: "#08979c",
  orange: "#d46b08",
  red: "#cf1322",
  default: "#8c8c8c",
};
const EtiquetaMovel = ({ texto, cor }: { texto: string; cor: string }) => (
  <MTag color={COR_MOVEL[cor] ?? COR_MOVEL.default} fill="outline" style={{ marginRight: 4, marginTop: 4, whiteSpace: "normal" }}>
    {texto}
  </MTag>
);

/** Ordenar por uma coluna sem tirar as fechadas do fim (o antd inverte o
 * resultado na ordem descendente, por isso a separação inverte-se também). */
const comFechadasNoFim =
  (cmp: (a: Egua, b: Egua) => number) =>
  (a: Egua, b: Egua, ordem?: "ascend" | "descend" | null) =>
    (fechada(a) - fechada(b)) * (ordem === "descend" ? -1 : 1) || cmp(a, b);

function useEguas() {
  const t = useT();
  const navigate = useNavigate();
  const resumo = useResumo();
  const q = useQuery({ queryKey: ["animais", "eguas"], queryFn: () => api<Egua[]>("/animais/eguas") });
  const [texto, setTexto] = useState("");
  // Tipo (éguas / receptoras) e situação (na clínica / externas).
  const [tipo, setTipo] = useState<"todos" | "egua" | "receptora">("todos");
  const [situacao, setSituacao] = useState<"todas" | "aqui" | "externas">("todas");
  const procura = texto.trim().toLowerCase();
  // As que estão fechadas (sem estadia nem externa em aberto) ficam sempre no fim.
  const lista = (q.data ?? []).filter(
    (e) =>
      (tipo === "todos" || e.tipo === tipo) &&
      (situacao === "todas" ||
        (situacao === "externas" ? e.em_aberto === "externo" : !!e.em_aberto && e.em_aberto !== "externo")) &&
      (!procura || e.nome.toLowerCase().includes(procura) || (e.proprietario ?? "").toLowerCase().includes(procura)),
  ).sort((a, b) => fechada(a) - fechada(b));
  return {
    t,
    q,
    lista,
    texto,
    setTexto,
    tipo,
    setTipo,
    situacao,
    setSituacao,
    abrir: (e: Egua) => navigate(`/animais/${e.id}?tab=diario`),
    tipos: [
      { value: "todos" as const, label: t("web.daily.mares.all") },
      { value: "egua" as const, label: t("web.stays.animals.egua") },
      { value: "receptora" as const, label: t("web.stays.animals.receptora") },
    ],
    situacoes: [
      { value: "todas" as const, label: t("web.daily.mares.all") },
      { value: "aqui" as const, label: t("web.daily.mares.here") },
      { value: "externas" as const, label: t("web.daily.mares.external") },
    ],
    naClinica: (e: Egua) => (e.em_aberto ? t(`web.stays.kind.${e.em_aberto}`) : null),
    consulta: (e: Egua) => (e.proxima_consulta ? t("web.daily.mares.next_visit", { data: dataCurta(e.proxima_consulta) }) : null),
    // Resumo do último exame (ovários e útero), como na página da TE — só
    // nas que ainda estão em trabalho: por inseminar (com consulta marcada) ou
    // receptoras à espera de embrião; não nas inseminadas / com embrião / gestantes.
    exame: ({ ultimo_exame: d, proxima_consulta, repro, ciclo }: Egua) =>
      d && (proxima_consulta || ciclo) && (!repro || repro.resultado === "falhou")
        ? (["OE", "OD", "UT"] as const)
            .map((f) => resumo(d, f) && `${f}: ${resumo(d, f)}`)
            .filter(Boolean)
            .join(" · ") || null
        : null,
    atrasada: (e: Egua) => !!e.proxima_consulta && dayjs(e.proxima_consulta).isBefore(dayjs(), "day"),
  };
}

export function EguasPage() {
  // "Nova égua": o formulário das Estadias, mas por defeito sem entrada na clínica.
  const [nova, setNova] = useState(false);
  return (
    <>
      {useIsMobile() ? <EguasMobile novaEgua={() => setNova(true)} /> : <EguasDesktop novaEgua={() => setNova(true)} />}
      <NovaEstadia egua aberto={nova} onClose={() => setNova(false)} />
    </>
  );
}

function EguasDesktop({ novaEgua }: { novaEgua: () => void }) {
  const x = useEguas();
  const { t } = x;
  const errorMessage = useErrorMessage();
  if (x.q.isError) return <Alert type="error" showIcon title={errorMessage(x.q.error)} />;
  return (
    <Card
      size="small"
      title={`${t("web.daily.mares.title")} (${x.lista.length})`}
      extra={
        <Space>
          <Input.Search
            allowClear
            placeholder={t("web.daily.mares.filter")}
            style={{ width: 260 }}
            value={x.texto}
            onChange={(e) => x.setTexto(e.target.value)}
          />
          <Segmented options={x.tipos} value={x.tipo} onChange={x.setTipo} />
          <Segmented options={x.situacoes} value={x.situacao} onChange={x.setSituacao} />
          <Button type="primary" icon={<PlusOutlined />} onClick={novaEgua}>
            {t("web.daily.mares.new")}
          </Button>
        </Space>
      }
    >
      <Table<Egua>
        size="small"
        rowKey="id"
        loading={x.q.isFetching}
        dataSource={x.lista}
        pagination={{ defaultPageSize: 50, showSizeChanger: true, hideOnSinglePage: true }}
        onRow={(e) => ({ onClick: () => x.abrir(e), style: { cursor: "pointer" } })}
        locale={{ emptyText: t("web.daily.mares.none") }}
        columns={[
          {
            title: t("web.dashboard.mare"),
            dataIndex: "nome",
            sorter: comFechadasNoFim((a, b) => a.nome.localeCompare(b.nome)),
            render: (v: string) => <Typography.Text strong>{v}</Typography.Text>,
          },
          {
            title: t("web.dashboard.owner"),
            dataIndex: "proprietario",
            sorter: comFechadasNoFim((a, b) => (a.proprietario ?? "").localeCompare(b.proprietario ?? "")),
            render: (v: string | null) => v ?? "—",
          },
          { title: t("web.daily.mares.col.type"), dataIndex: "tipo", width: 110, render: (v: string) => t(`web.stays.animal.${v}`) },
          {
            title: t("web.daily.mares.col.where"),
            key: "aqui",
            width: 120,
            render: (_, e) => (x.naClinica(e) ? <Tag color={e.em_aberto === "externo" ? "default" : "green"}>{x.naClinica(e)}</Tag> : null),
          },
          {
            title: t("web.daily.mares.col.state"),
            key: "repro",
            render: (_, e) => (
              <Space size={4} wrap>
                <TagReprodutivo r={e.repro} />
                <TagCiclo c={e.ciclo} />
              </Space>
            ),
          },
          {
            title: t("web.daily.mares.col.next"),
            key: "proxima",
            width: 140,
            sorter: comFechadasNoFim((a, b) => (a.proxima_consulta ?? "9").localeCompare(b.proxima_consulta ?? "9")),
            render: (_, e) => (e.proxima_consulta ? <Tag color={x.atrasada(e) ? "red" : "green"}>{dataCurta(e.proxima_consulta)}</Tag> : null),
          },
          {
            title: t("web.embryo.col.exam"),
            key: "exame",
            render: (_, e) => x.exame(e),
          },
          {
            title: t("web.daily.mares.col.last"),
            dataIndex: "ultimo_registo",
            width: 130,
            sorter: comFechadasNoFim((a, b) => (a.ultimo_registo ?? "").localeCompare(b.ultimo_registo ?? "")),
            render: (v: string | null) => (v ? dataCurta(v) : "—"),
          },
        ]}
      />
    </Card>
  );
}

function EguasMobile({ novaEgua }: { novaEgua: () => void }) {
  const x = useEguas();
  const { t } = x;
  const estadoRepro = useEstadoReprodutivo();
  const textoCiclo = useTextoCiclo();
  const errorMessage = useErrorMessage();
  if (x.q.isError) return <ErrorBlock status="default" title={errorMessage(x.q.error)} description="" />;
  return (
    <>
      <div style={{ padding: "8px 12px", background: "#fff" }}>
        <SearchBar value={x.texto} onChange={x.setTexto} placeholder={t("web.daily.mares.filter")} />
        <Selector
          style={{ marginTop: 8 }}
          columns={3}
          showCheckMark={false}
          options={x.tipos}
          value={[x.tipo]}
          onChange={(v) => v.length && x.setTipo(v[0])}
        />
        <Selector
          style={{ marginTop: 8 }}
          columns={3}
          showCheckMark={false}
          options={x.situacoes}
          value={[x.situacao]}
          onChange={(v) => v.length && x.setSituacao(v[0])}
        />
      </div>
      {!x.q.data ? (
        <div style={{ textAlign: "center", padding: 48 }}>
          <DotLoading color="primary" />
        </div>
      ) : (
        <List header={`${t("web.daily.mares.title")} (${x.lista.length})`}>
          {x.lista.map((e) => (
            <List.Item
              key={e.id}
              arrow
              // O mesmo que as colunas do computador: tipo, dono, último registo,
              // situação, estado, ciclo, próxima consulta e o resumo do exame.
              description={
                <>
                  <div>
                    {[
                      t(`web.stays.animal.${e.tipo}`),
                      e.proprietario ?? "—",
                      e.ultimo_registo && `${t("web.daily.mares.col.last")} ${dataCurta(e.ultimo_registo)}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                  <div>
                    {x.naClinica(e) && <EtiquetaMovel texto={x.naClinica(e)!} cor={e.em_aberto === "externo" ? "default" : "green"} />}
                    {estadoRepro(e.repro) && <EtiquetaMovel {...estadoRepro(e.repro)!} />}
                    {textoCiclo(e.ciclo) && <EtiquetaMovel {...textoCiclo(e.ciclo)!} />}
                    {x.consulta(e) && <EtiquetaMovel texto={x.consulta(e)!} cor={x.atrasada(e) ? "red" : "green"} />}
                  </div>
                  {x.exame(e) && <div style={{ marginTop: 4 }}>{x.exame(e)}</div>}
                </>
              }
              onClick={() => x.abrir(e)}
            >
              {e.nome}
            </List.Item>
          ))}
          {!x.lista.length && (
            <List.Item>
              <span style={{ color: "#999" }}>{t("web.daily.mares.none")}</span>
            </List.Item>
          )}
        </List>
      )}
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
        onClick={novaEgua}
      >
        <AddOutline fontSize={26} />
      </FloatingBubble>
    </>
  );
}
