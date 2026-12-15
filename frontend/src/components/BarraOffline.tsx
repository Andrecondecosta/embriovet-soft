import { useEffect, useState } from "react";
import dayjs from "dayjs";
import { Alert, Button, Drawer, Empty, Flex, List as AList, Popconfirm, Space, Tag, Typography } from "antd";
import { CloudSyncOutlined, DisconnectOutlined, WarningOutlined } from "@ant-design/icons";
import { Button as MButton, Dialog, List, Popup } from "antd-mobile";

import { useT } from "../i18n/I18n";
import { useIsMobile } from "./responsive";
import { notifySuccess } from "./errors";
import { apagarDaFila, campoConfirmar, definirAvisoFila, enviarFila, reenviar, useOffline, type ItemFila } from "../offline/fila";

/**
 * Estado do trabalho offline, por cima das páginas: "Sem rede — dados de
 * 08:15", "3 por enviar", "A enviar…", "1 com problema". Tocar abre a lista
 * do que está no aparelho por enviar, com o que fazer a cada um.
 */
export function BarraOffline() {
  const t = useT();
  const isMobile = useIsMobile();
  const { online, fila, aEnviar, pacoteEm, precisaLogin } = useOffline();
  const [aberto, setAberto] = useState(false);

  // Uma gravação ficou no aparelho (sem rede): avisa.
  useEffect(() => definirAvisoFila(() => notifySuccess(t("web.offline.saved_device"))), [t]);

  const erros = fila.filter((i) => i.erro);
  const porEnviar = fila.length - erros.length;
  if (online && !fila.length && !precisaLogin) return null;

  const partes = [
    !online && (pacoteEm ? t("web.offline.no_network_data", { hora: dayjs(pacoteEm).format("DD/MM HH:mm") }) : t("web.offline.no_network")),
    aEnviar ? t("web.offline.sending") : porEnviar > 0 && t("web.offline.pending", { n: porEnviar }),
    erros.length > 0 && t("web.offline.problems", { n: erros.length }),
    precisaLogin && t("web.offline.login_again"),
  ].filter(Boolean);
  const texto = partes.join(" · ");
  const tipo = erros.length || precisaLogin ? "error" : !online ? "warning" : "info";
  const icone = erros.length ? <WarningOutlined /> : !online ? <DisconnectOutlined /> : <CloudSyncOutlined />;

  const lista = <ListaFila fila={fila} online={online} />;

  if (isMobile)
    return (
      <>
        <div
          onClick={() => setAberto(true)}
          style={{
            background: tipo === "error" ? "#fff1f0" : tipo === "warning" ? "#fffbe6" : "#e6f4ff",
            color: tipo === "error" ? "#cf1322" : tipo === "warning" ? "#ad6800" : "#0958d9",
            fontSize: 13,
            padding: "6px 12px",
            display: "flex",
            gap: 6,
            alignItems: "center",
            flexShrink: 0,
          }}
        >
          {icone} <span style={{ flex: 1 }}>{texto}</span>
          {fila.length > 0 && <span style={{ textDecoration: "underline" }}>{t("web.offline.see")}</span>}
        </div>
        <Popup
          visible={aberto}
          onMaskClick={() => setAberto(false)}
          bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16, maxHeight: "80dvh", overflowY: "auto" }}
        >
          <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 8 }}>{t("web.offline.title")}</div>
          {lista}
        </Popup>
      </>
    );

  return (
    <>
      <Alert
        type={tipo}
        showIcon
        icon={icone}
        style={{ marginBottom: 12 }}
        title={texto}
        action={
          fila.length > 0 && (
            <Button size="small" onClick={() => setAberto(true)}>
              {t("web.offline.see")}
            </Button>
          )
        }
      />
      <Drawer open={aberto} onClose={() => setAberto(false)} title={t("web.offline.title")} width={520}>
        {lista}
      </Drawer>
    </>
  );
}

/** O que está no aparelho por enviar: o quê, que animal, quando; e, nos que o
 *  servidor recusou, porquê e o que fazer (confirmar e enviar, tentar, apagar). */
function ListaFila({ fila, online }: { fila: ItemFila[]; online: boolean }) {
  const t = useT();
  const isMobile = useIsMobile();
  if (!fila.length) return <Empty description={t("web.offline.empty")} />;
  const titulo = (i: ItemFila) => [t(i.rotulo), i.animal].filter(Boolean).join(" · ");
  const quando = (i: ItemFila) => dayjs(i.criadoEm).format("DD/MM HH:mm");
  const motivo = (i: ItemFila) => i.erro && t(i.erro.code, i.erro.params);
  const acaoEnviar = (i: ItemFila) => (i.erro && campoConfirmar(i.erro.code) ? t("web.offline.confirm_send") : t("web.offline.retry"));
  const apagar = (i: ItemFila) => void apagarDaFila(i.id);

  if (isMobile)
    return (
      <>
        <List style={{ margin: "0 -16px" }}>
          {fila.map((i) => (
            <List.Item
              key={i.id}
              description={
                <>
                  <div>{quando(i)}</div>
                  {i.erro && <div style={{ color: "#cf1322" }}>{motivo(i)}</div>}
                  {i.erro && (
                    <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                      <MButton size="mini" color="primary" fill="outline" onClick={() => void reenviar(i)}>
                        {acaoEnviar(i)}
                      </MButton>
                      <MButton
                        size="mini"
                        color="danger"
                        fill="outline"
                        onClick={() =>
                          void Dialog.confirm({
                            content: t("web.offline.delete_confirm"),
                            confirmText: t("btn.delete"),
                            cancelText: t("web.common.cancel"),
                            onConfirm: () => apagar(i),
                          })
                        }
                      >
                        {t("btn.delete")}
                      </MButton>
                    </div>
                  )}
                </>
              }
            >
              {titulo(i)}
            </List.Item>
          ))}
        </List>
        {online && (
          <MButton block color="primary" style={{ marginTop: 12 }} onClick={() => void enviarFila()}>
            {t("web.offline.send_now")}
          </MButton>
        )}
      </>
    );

  return (
    <Flex vertical gap={12}>
      <AList
        size="small"
        dataSource={fila}
        renderItem={(i) => (
          <AList.Item
            actions={
              i.erro
                ? [
                    <Button key="e" size="small" type="link" onClick={() => void reenviar(i)}>
                      {acaoEnviar(i)}
                    </Button>,
                    <Popconfirm key="a" title={t("web.offline.delete_confirm")} okText={t("btn.delete")} cancelText={t("web.common.cancel")} onConfirm={() => apagar(i)}>
                      <Button size="small" type="link" danger>
                        {t("btn.delete")}
                      </Button>
                    </Popconfirm>,
                  ]
                : [<Tag key="p">{t("web.offline.waiting")}</Tag>]
            }
          >
            <AList.Item.Meta
              title={titulo(i)}
              description={
                <Space orientation="vertical" size={0}>
                  <Typography.Text type="secondary">{quando(i)}</Typography.Text>
                  {i.erro && <Typography.Text type="danger">{motivo(i)}</Typography.Text>}
                </Space>
              }
            />
          </AList.Item>
        )}
      />
      {online && (
        <Button type="primary" onClick={() => void enviarFila()}>
          {t("web.offline.send_now")}
        </Button>
      )}
    </Flex>
  );
}
