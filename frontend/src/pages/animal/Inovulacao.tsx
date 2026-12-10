import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import dayjs, { type Dayjs } from "dayjs";
import { Alert, DatePicker, Flex, Modal, Select, Typography } from "antd";
import { Button as MButton, List, Popup, Radio } from "antd-mobile";

import { api } from "../../api/client";
import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { notifySuccess, useNotifyError } from "../../components/errors";
import { dataCurta } from "../../components/csv";
import { DataCampo, SeletorPesquisa } from "../../components/mobile";
import { FORMATO_DATA } from "../../components/datas";
import { useOpcoes } from "../stock/api";
import { localEmbriao, useEmbrioes, type EmbriaoCongelado } from "../embrioes/api";

const FMT = "YYYY-MM-DD";
// O DG faz-se quando o embrião tem ~14 dias.
const IDADE_DG = 14;

/**
 * Inovulação na receptora com um embrião congelado (dos contentores):
 * escolhe-se o embrião, o dia do diagnóstico e o proprietário. O embrião sai
 * do contentor e segue como uma transferência (DG, confirmações, parto).
 */
export function Inovulacao({ receptoraId, nome, aberto, onClose }: { receptoraId: number; nome: string; aberto: boolean; onClose: () => void }) {
  const t = useT();
  const isMobile = useIsMobile();
  const notifyError = useNotifyError();
  const queryClient = useQueryClient();
  const q = useEmbrioes(false, aberto);
  const donos = useOpcoes("proprietarios", true);
  const [embriao, setEmbriao] = useState<EmbriaoCongelado | null>(null);
  const [data, setData] = useState<string | null>(null);
  const [dono, setDono] = useState<number | null>(null);
  const amanha = dayjs().add(1, "day").startOf("day");

  useEffect(() => {
    if (aberto) setEmbriao(null);
  }, [aberto]);

  const escolher = (e: EmbriaoCongelado | undefined) => {
    if (!e) return;
    setEmbriao(e);
    setDono(e.dono_id);
    // Idade do embrião quando congelou: o DG fica para quando fizer ~14 dias.
    const idade = e.dia_embriao ?? (e.data_fecundacao ? dayjs(e.data_congelacao).diff(dayjs(e.data_fecundacao), "day") : 8);
    const dg = dayjs().add(Math.max(IDADE_DG - idade, 1), "day");
    setData(dg.format(FMT));
  };

  const gravar = useMutation({
    mutationFn: () => api(`/animais/${receptoraId}/inovulacao`, "POST", { embriao_id: embriao?.id, data_diagnostico: data, dono_id: dono }),
    onSuccess: () => {
      for (const k of [["animal"], ["animais"], ["trabalho"], ["dashboard"], ["embrioes"], ["mapa"]]) queryClient.invalidateQueries({ queryKey: k });
      notifySuccess(t("web.embryo.inovulated", { name: nome }));
      onClose();
    },
    onError: notifyError,
  });

  const lista = q.data ?? [];
  const rotulo = (e: EmbriaoCongelado) => `${e.mae} × ${e.pai ?? "—"} · ${e.proprietario ?? "—"} · ${localEmbriao(e)} · ${dataCurta(e.data_congelacao)}`;
  const opcoesDonos = (donos.data ?? []).map((d) => ({ value: d.id, label: d.nome }));
  const titulo = t("web.embryo.ino_title", { name: nome });
  const vazio = q.data && !lista.length && <Alert type="info" showIcon title={t("web.embryo.none_frozen")} />;

  if (isMobile)
    return (
      <Popup
        visible={aberto}
        onMaskClick={onClose}
        bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16, maxHeight: "85dvh", overflowY: "auto", paddingBottom: "calc(16px + env(safe-area-inset-bottom))" }}
      >
        <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 8 }}>{titulo}</div>
        {vazio}
        <Radio.Group value={embriao?.id} onChange={(v) => escolher(lista.find((e) => e.id === v))}>
          <List style={{ margin: "0 -16px" }}>
            {lista.map((e) => (
              <List.Item key={e.id} prefix={<Radio value={e.id} />} description={`${e.proprietario ?? "—"} · ${localEmbriao(e)} · ${dataCurta(e.data_congelacao)}`}>
                {e.mae} × {e.pai ?? "—"}
              </List.Item>
            ))}
          </List>
        </Radio.Group>
        {embriao && (
          <>
            <div style={{ fontSize: 13, color: "#999", margin: "12px 0 6px" }}>{t("web.embryo.dg_day")}</div>
            <DataCampo value={data} onChange={setData} min={amanha.toDate()} />
            <div style={{ fontSize: 13, color: "#999", margin: "12px 0 6px" }}>{t("web.embryo.owner")}</div>
            <SeletorPesquisa<number> titulo={t("web.embryo.owner")} value={dono} onChange={(v) => setDono(v ?? null)} opcoes={opcoesDonos} />
          </>
        )}
        <MButton block color="primary" disabled={!embriao || !data || !dono} loading={gravar.isPending} style={{ marginTop: 14 }} onClick={() => gravar.mutate()}>
          {t("web.embryo.ino_save")}
        </MButton>
      </Popup>
    );

  return (
    <Modal
      open={aberto}
      onCancel={onClose}
      title={titulo}
      okText={t("web.embryo.ino_save")}
      cancelText={t("web.common.cancel")}
      okButtonProps={{ disabled: !embriao || !data || !dono }}
      confirmLoading={gravar.isPending}
      onOk={() => gravar.mutate()}
      width={560}
      destroyOnHidden
    >
      <Flex vertical gap={12}>
        {vazio}
        <div>
          <Typography.Text type="secondary">{t("web.embryo.frozen_embryo")}</Typography.Text>
          <Select
            showSearch
            optionFilterProp="label"
            style={{ width: "100%", marginTop: 4 }}
            placeholder={t("web.embryo.frozen_embryo")}
            value={embriao?.id}
            onChange={(v) => escolher(lista.find((e) => e.id === v))}
            options={lista.map((e) => ({ value: e.id, label: rotulo(e) }))}
          />
        </div>
        {embriao && (
          <>
            <div>
              <Typography.Text type="secondary">{t("web.embryo.dg_day")}</Typography.Text>
              <DatePicker
                format={FORMATO_DATA}
                allowClear={false}
                style={{ width: "100%", marginTop: 4 }}
                value={data ? dayjs(data) : null}
                disabledDate={(d: Dayjs) => d.isBefore(amanha, "day")}
                onChange={(d) => setData(d ? d.format(FMT) : null)}
              />
            </div>
            <div>
              <Typography.Text type="secondary">{t("web.embryo.owner")}</Typography.Text>
              <Select showSearch optionFilterProp="label" style={{ width: "100%", marginTop: 4 }} value={dono} onChange={setDono} options={opcoesDonos} />
            </div>
          </>
        )}
      </Flex>
    </Modal>
  );
}
