import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import dayjs, { type Dayjs } from "dayjs";
import { Alert, Button, DatePicker, Flex, Modal, Segmented, Typography } from "antd";
import { Button as MButton, Popup, Selector } from "antd-mobile";

import { api, ficouOffline } from "../../api/client";
import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { notifySuccess, useNotifyError } from "../../components/errors";
import { DataCampo } from "../../components/mobile";
import { FORMATO_DATA } from "../../components/datas";

type Decisao = "diagnostico" | "transferencia" | "sem_efeito";
const DECISOES: Decisao[] = ["diagnostico", "transferencia", "sem_efeito"];
// Dias sugeridos depois da ovulação (mudam-se no calendário).
const SUGESTAO: Record<Exclude<Decisao, "sem_efeito">, number> = { diagnostico: 14, transferencia: 8 };
const DIAS_PG = 5;
const FMT = "YYYY-MM-DD";

/**
 * Depois de gravar uma consulta com ovulação: diagnóstico ou transferência de
 * embrião (no dia escolhido), ou sem efeito (PG daqui a 5 dias). O dia
 * escolhido é a próxima consulta. "Agora não" segue para a próxima consulta.
 */
export function AposOvulacao({
  animalId,
  nome,
  ovulacao,
  onClose,
}: {
  animalId: number;
  nome: string;
  /** Dia da ovulação (o da consulta); null = fechado. */
  ovulacao: string | null;
  /** feito = marcou-se o passo seguinte (não falta a próxima consulta). */
  onClose: (feito: boolean) => void;
}) {
  const t = useT();
  const isMobile = useIsMobile();
  const notifyError = useNotifyError();
  const queryClient = useQueryClient();
  const [decisao, setDecisao] = useState<Decisao | null>(null);
  const [data, setData] = useState<string | null>(null);
  const aberto = ovulacao !== null;
  const amanha = dayjs().add(1, "day").startOf("day");

  useEffect(() => {
    if (aberto) setDecisao(null);
  }, [aberto]);

  const escolher = (d: Decisao) => {
    setDecisao(d);
    if (d === "sem_efeito") return setData(null);
    const sugerido = dayjs(ovulacao).add(SUGESTAO[d], "day");
    setData((sugerido.isBefore(amanha) ? amanha : sugerido).format(FMT));
  };

  const gravar = useMutation({
    mutationFn: () => api<{ data: string }>(`/animais/${animalId}/apos-ovulacao`, "POST", { decisao, data, ovulacao }),
    onSuccess: (r) => {
      for (const k of [["animal", animalId], ["trabalho"], ["dashboard"], ["animais"]]) queryClient.invalidateQueries({ queryKey: k });
      if (!ficouOffline(r))
        notifySuccess(t("web.ovulation.saved", { what: decisao === "sem_efeito" ? "PG" : t(`web.ovulation.${decisao}`), data: dayjs(r.data).format("DD/MM/YYYY") }));
      onClose(true);
    },
    onError: notifyError,
  });

  const opcoes = DECISOES.map((d) => ({ value: d, label: t(`web.ovulation.${d}`) }));
  const pg = dayjs().add(DIAS_PG, "day").format("DD/MM/YYYY");
  const pronto = decisao === "sem_efeito" || (!!decisao && !!data);
  const titulo = t("web.ovulation.title", { name: nome });

  if (isMobile)
    return (
      <Popup visible={aberto} bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: "14px 16px", paddingBottom: "calc(14px + env(safe-area-inset-bottom))" }}>
        <div style={{ fontWeight: 600, fontSize: 16 }}>{titulo}</div>
        <div style={{ fontSize: 13, color: "#999", margin: "6px 0 10px" }}>{t("web.ovulation.question")}</div>
        <Selector columns={1} options={opcoes} value={decisao ? [decisao] : []} onChange={(v) => v[0] && escolher(v[0])} />
        {decisao && decisao !== "sem_efeito" && (
          <>
            <div style={{ fontSize: 13, color: "#999", margin: "12px 0 6px" }}>{t(`web.ovulation.day_${decisao}`)}</div>
            <DataCampo value={data} onChange={setData} min={amanha.toDate()} />
          </>
        )}
        {decisao === "sem_efeito" && <div style={{ marginTop: 12 }}>{t("web.ovulation.pg", { data: pg })}</div>}
        {decisao && <div style={{ fontSize: 12, color: "#999", marginTop: 8 }}>{t("web.ovulation.help")}</div>}
        <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
          <MButton block onClick={() => onClose(false)}>
            {t("web.ovulation.later")}
          </MButton>
          <MButton block color="primary" disabled={!pronto} loading={gravar.isPending} onClick={() => gravar.mutate()}>
            {t("web.ovulation.save")}
          </MButton>
        </div>
      </Popup>
    );

  return (
    <Modal
      open={aberto}
      title={titulo}
      closable={false}
      mask={{ closable: false }}
      keyboard={false}
      width={480}
      footer={
        <Flex justify="end" gap={8}>
          <Button onClick={() => onClose(false)}>{t("web.ovulation.later")}</Button>
          <Button type="primary" disabled={!pronto} loading={gravar.isPending} onClick={() => gravar.mutate()}>
            {t("web.ovulation.save")}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={12}>
        <div>
          <Typography.Text type="secondary">{t("web.ovulation.question")}</Typography.Text>
          <Segmented
            block
            style={{ marginTop: 4 }}
            options={opcoes}
            value={decisao ?? (null as unknown as Decisao)}
            onChange={(v) => escolher(v as Decisao)}
          />
        </div>
        {decisao && decisao !== "sem_efeito" && (
          <div>
            <Typography.Text type="secondary">{t(`web.ovulation.day_${decisao}`)}</Typography.Text>
            <DatePicker
              format={FORMATO_DATA}
              allowClear={false}
              style={{ width: "100%", marginTop: 4 }}
              value={data ? dayjs(data) : null}
              disabledDate={(d: Dayjs) => d.isBefore(amanha, "day")}
              onChange={(d) => setData(d ? d.format(FMT) : null)}
            />
          </div>
        )}
        {decisao === "sem_efeito" && <Alert type="warning" showIcon title={t("web.ovulation.pg", { data: pg })} />}
        {decisao && <Typography.Text type="secondary">{t("web.ovulation.help")}</Typography.Text>}
      </Flex>
    </Modal>
  );
}
