import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Flex, Input, Modal, Space, Table, Tag, Typography } from "antd";
import { AimOutlined, EditOutlined, SearchOutlined } from "@ant-design/icons";
import { Button as MButton, Input as MInput, List, Popup } from "antd-mobile";

import { api } from "../../api/client";
import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { notifySuccess, useNotifyError } from "../../components/errors";
import { pontoGps } from "../deslocacoes/paragem";

interface Ponto {
  lat: number;
  lng: number;
}
interface Local {
  estadia_id: number;
  animal_id: number;
  animal: string;
  dono_id: number | null;
  proprietario: string | null;
  texto: string | null;
  mapa: string | null;
  ponto: Ponto | null;
  morada: string | null;
}

const COORDS = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/;
const lerPonto = (s: string): Ponto | null => {
  const m = COORDS.exec(s);
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
};
const textoPonto = (p: Ponto | null | undefined) => (p ? `${p.lat}, ${p.lng}` : "");
const linkMaps = (p: Ponto) => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;

/** Um ponto: escrever "lat, lng", usar a localização deste aparelho ou procurar uma morada. */
function EditorPonto({ valor, onChange, morada }: { valor: string; onChange: (v: string) => void; morada?: string | null }) {
  const t = useT();
  const isMobile = useIsMobile();
  const notifyError = useNotifyError();
  const [procura, setProcura] = useState(morada ?? "");
  const [aProcurar, setAProcurar] = useState(false);
  const aqui = async () => {
    const p = await pontoGps();
    if (!p) return notifyError(new Error("gps"));
    onChange(textoPonto(p));
  };
  const procurar = async () => {
    setAProcurar(true);
    try {
      onChange(textoPonto(await api<Ponto>(`/voltas/procurar?texto=${encodeURIComponent(procura)}`)));
    } catch (e) {
      notifyError(e);
    } finally {
      setAProcurar(false);
    }
  };
  const ponto = lerPonto(valor);
  if (isMobile)
    return (
      <>
        <MInput value={valor} onChange={onChange} placeholder="41.1496, -8.6110" style={{ border: "1px solid #ddd", borderRadius: 6, padding: "6px 10px" }} />
        <MButton block size="small" style={{ marginTop: 8 }} onClick={() => void aqui()}>
          <AimOutlined /> {t("web.trips.use_here")}
        </MButton>
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <MInput value={procura} onChange={setProcura} placeholder={t("web.trips.address")} style={{ flex: 1, border: "1px solid #ddd", borderRadius: 6, padding: "6px 10px" }} />
          <MButton size="small" loading={aProcurar} disabled={!procura.trim()} onClick={() => void procurar()}>
            {t("web.trips.search")}
          </MButton>
        </div>
        {ponto && (
          <a href={linkMaps(ponto)} target="_blank" rel="noreferrer" style={{ display: "block", marginTop: 8, fontSize: 13 }}>
            {t("web.trips.see_point")}
          </a>
        )}
      </>
    );
  return (
    <Flex vertical gap={8}>
      <Space wrap>
        <Input style={{ width: 230 }} placeholder="41.1496, -8.6110" value={valor} onChange={(e) => onChange(e.target.value)} status={valor && !ponto ? "error" : undefined} />
        <Button icon={<AimOutlined />} onClick={() => void aqui()}>
          {t("web.trips.use_here")}
        </Button>
        {ponto && (
          <a href={linkMaps(ponto)} target="_blank" rel="noreferrer">
            {t("web.trips.see_point")}
          </a>
        )}
      </Space>
      <Space.Compact style={{ maxWidth: 520 }}>
        <Input placeholder={t("web.trips.address")} value={procura} onChange={(e) => setProcura(e.target.value)} onPressEnter={() => void procurar()} />
        <Button icon={<SearchOutlined />} loading={aProcurar} disabled={!procura.trim()} onClick={() => void procurar()}>
          {t("web.trips.search")}
        </Button>
      </Space.Compact>
    </Flex>
  );
}

/** Definições › Deslocações: a localização da clínica (de onde saem e para
 *  onde voltam as voltas) e a das éguas externas (o ponto de cada cliente). */
export function DeslocacoesTab() {
  return (
    <Flex vertical gap={12}>
      <LocalClinica />
      <LocaisCavalos />
    </Flex>
  );
}

function LocalClinica() {
  const t = useT();
  const isMobile = useIsMobile();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const q = useQuery({ queryKey: ["voltas", "clinica"], queryFn: () => api<Ponto | null>("/voltas/clinica") });
  const [valor, setValor] = useState<string | null>(null);
  const atual = valor ?? textoPonto(q.data);
  const gravar = useMutation({
    mutationFn: (p: Ponto) => api("/voltas/clinica", "PUT", p),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["voltas"] });
      setValor(null);
      notifySuccess(t("web.trips.clinic_saved"));
    },
    onError: notifyError,
  });
  const ponto = lerPonto(atual);
  const corpo = (
    <>
      {!q.data && q.isSuccess && <Alert type="warning" showIcon style={{ marginBottom: 8 }} title={t("web.trips.no_clinic")} />}
      <Typography.Paragraph type="secondary">{t("web.trips.clinic_help")}</Typography.Paragraph>
      <EditorPonto valor={atual} onChange={setValor} />
    </>
  );
  if (isMobile)
    return (
      <div style={{ background: "#fff", padding: 12 }}>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>{t("web.trips.clinic")}</div>
        {corpo}
        <MButton block color="primary" style={{ marginTop: 10 }} disabled={!ponto || valor === null} loading={gravar.isPending} onClick={() => void (ponto && gravar.mutate(ponto))}>
          {t("web.trips.save")}
        </MButton>
      </div>
    );
  return (
    <Card
      size="small"
      title={t("web.trips.clinic")}
      extra={
        <Button type="primary" disabled={!ponto || valor === null} loading={gravar.isPending} onClick={() => void (ponto && gravar.mutate(ponto))}>
          {t("web.trips.save")}
        </Button>
      }
    >
      {corpo}
    </Card>
  );
}

function LocaisCavalos() {
  const t = useT();
  const isMobile = useIsMobile();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const q = useQuery({ queryKey: ["voltas", "locais"], queryFn: () => api<Local[]>("/voltas/locais") });
  const [editar, setEditar] = useState<Local | null>(null);
  const [texto, setTexto] = useState("");
  const [ponto, setPonto] = useState("");
  const [filtro, setFiltro] = useState("");
  const gravar = useMutation({
    mutationFn: (l: Local) => api(`/estadias/${l.estadia_id}/localizacao`, "PUT", { texto: texto.trim() || null, mapa: ponto.trim() || null }),
    onSuccess: () => {
      for (const k of [["voltas"], ["animal"], ["trabalho"]]) qc.invalidateQueries({ queryKey: k });
      setEditar(null);
      notifySuccess(t("web.trips.location_saved"));
    },
    onError: notifyError,
  });
  const abrir = (l: Local) => {
    setEditar(l);
    setTexto(l.texto ?? "");
    setPonto(l.ponto ? textoPonto(l.ponto) : "");
  };
  const procura = filtro.trim().toLowerCase();
  const lista = (q.data ?? []).filter((l) => !procura || [l.animal, l.proprietario, l.texto].some((x) => (x ?? "").toLowerCase().includes(procura)));
  const pontoValido = !ponto.trim() || !!lerPonto(ponto);
  const formulario = editar && (
    <Flex vertical gap={10}>
      <div>
        <Typography.Text type="secondary">{t("web.trips.place_text")}</Typography.Text>
        {isMobile ? (
          <MInput value={texto} onChange={setTexto} style={{ border: "1px solid #ddd", borderRadius: 6, padding: "6px 10px", marginTop: 4 }} />
        ) : (
          <Input style={{ marginTop: 4 }} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={t("web.trips.place_text_ph")} />
        )}
      </div>
      <div>
        <Typography.Text type="secondary">{t("web.trips.point")}</Typography.Text>
        <div style={{ marginTop: 4 }}>
          <EditorPonto valor={ponto} onChange={setPonto} morada={editar.texto || editar.morada} />
        </div>
      </div>
    </Flex>
  );

  if (isMobile)
    return (
      <>
        <List header={`${t("web.trips.horses")} (${lista.length})`}>
          {lista.map((l) => (
            <List.Item
              key={l.estadia_id}
              arrow
              onClick={() => abrir(l)}
              description={[l.proprietario, l.texto, l.ponto ? textoPonto(l.ponto) : t("web.trips.no_point")].filter(Boolean).join(" · ")}
            >
              {l.animal}
            </List.Item>
          ))}
          {!lista.length && (
            <List.Item>
              <span style={{ color: "#999" }}>{t("web.trips.no_horses")}</span>
            </List.Item>
          )}
        </List>
        <Popup visible={!!editar} onMaskClick={() => setEditar(null)} bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16, maxHeight: "85dvh", overflowY: "auto" }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>{editar?.animal}</div>
          {formulario}
          <MButton block color="primary" style={{ marginTop: 12 }} disabled={!pontoValido} loading={gravar.isPending} onClick={() => void (editar && gravar.mutate(editar))}>
            {t("web.trips.save")}
          </MButton>
        </Popup>
      </>
    );

  return (
    <Card
      size="small"
      title={`${t("web.trips.horses")} (${lista.length})`}
      extra={<Input.Search allowClear style={{ width: 260 }} placeholder={t("web.daily.mares.filter")} value={filtro} onChange={(e) => setFiltro(e.target.value)} />}
    >
      <Typography.Paragraph type="secondary">{t("web.trips.horses_help")}</Typography.Paragraph>
      <Table<Local>
        size="small"
        rowKey="estadia_id"
        loading={q.isFetching}
        dataSource={lista}
        pagination={{ defaultPageSize: 50, hideOnSinglePage: true }}
        locale={{ emptyText: t("web.trips.no_horses") }}
        onRow={(l) => ({ onClick: () => abrir(l), style: { cursor: "pointer" } })}
        columns={[
          { title: t("web.trips.horse"), dataIndex: "animal", render: (v: string) => <Typography.Text strong>{v}</Typography.Text> },
          { title: t("web.dashboard.owner"), dataIndex: "proprietario", render: (v: string | null) => v ?? "—" },
          { title: t("web.trips.place_text"), dataIndex: "texto", render: (v: string | null) => v ?? "—" },
          {
            title: t("web.trips.point"),
            key: "ponto",
            render: (_, l) =>
              l.ponto ? (
                <a href={linkMaps(l.ponto)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                  {textoPonto(l.ponto)}
                </a>
              ) : (
                <Tag>{t("web.trips.no_point")}</Tag>
              ),
          },
          { key: "e", width: 50, render: () => <EditOutlined /> },
        ]}
      />
      <Modal
        open={!!editar}
        title={editar?.animal}
        onCancel={() => setEditar(null)}
        onOk={() => void (editar && gravar.mutate(editar))}
        okText={t("web.trips.save")}
        cancelText={t("web.common.cancel")}
        okButtonProps={{ disabled: !pontoValido }}
        confirmLoading={gravar.isPending}
        width={620}
        destroyOnHidden
      >
        {formulario}
      </Modal>
    </Card>
  );
}
