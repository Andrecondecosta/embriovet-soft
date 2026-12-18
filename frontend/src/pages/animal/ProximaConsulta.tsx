import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs, { type Dayjs } from "dayjs";
import { Alert, Button, DatePicker, Flex, Input, Modal, Segmented, Typography } from "antd";
import { Button as MButton, Input as MInput, List, Popup, Selector } from "antd-mobile";

import { api } from "../../api/client";
import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { notifySuccess, useNotifyError } from "../../components/errors";
import { DataCampo } from "../../components/mobile";
import { FORMATO_DATA } from "../../components/datas";
import type { Ciclo } from "../../components/CicloReceptora";

export interface EstadoConsulta {
  falta: boolean;
  terminadas: boolean;
  marcada: { id: number; data: string; observacoes: string } | null;
  /** O que o sistema já marcou (DG, confirmações, tratamentos…): pode mudar-se o dia. */
  outras: { id: number; tipo: string; data: string; motivo: string | null }[];
  /** "Inseminar" marcado (da indução): pode ser a própria próxima consulta. */
  inseminar: { id: number; data: string; motivo: string | null } | null;
  pode_terminar: boolean;
  /** Receptora: dia do ciclo; a partir do D10 sem embrião sugere-se PG. */
  receptora?: Ciclo | null;
}

export const useEstadoConsulta = (animalId: number, ativo = true) =>
  useQuery({
    queryKey: ["animal", animalId, "proxima-consulta"],
    queryFn: () => api<EstadoConsulta>(`/animais/${animalId}/proxima-consulta`),
    enabled: ativo,
  });

const PALAVRA = "TERMINAR";
// Tratamentos já têm o dia definido e não precisam de consulta: não servem de próxima consulta.
const TRATAMENTOS = ["tratamento", "induzir"];
const DIAS = [1, 2, 3, 4, 5, 6, 7];
const FMT = "YYYY-MM-DD";

/**
 * Próxima consulta, depois de gravar uma consulta. "Voltar" (ou tocar fora
 * do quadro) volta à consulta onde se estava, se veio de uma (`onVoltar`).
 * Se o sistema já marcou
 * alguma coisa (DG, confirmações, verificar ovulação, tratamentos…), mostra-se
 * com o dia para mudar e basta confirmar — não se marca outra por cima. Senão
 * marca-se o dia (1 a 7 dias ou outra data), terminam-se as consultas da égua
 * (escrevendo TERMINAR) ou volta-se à ficha (continua a faltar — a etiqueta
 * vermelha volta a abrir isto).
 */
export function ProximaConsulta({
  animalId,
  nome,
  aberto,
  onClose,
  onVoltar,
}: {
  animalId: number;
  nome: string;
  aberto: boolean;
  onClose: () => void;
  onVoltar?: () => void;
}) {
  const t = useT();
  const isMobile = useIsMobile();
  const notifyError = useNotifyError();
  const queryClient = useQueryClient();
  const q = useEstadoConsulta(animalId, aberto);
  const [data, setData] = useState<string | null>(null);
  const [obs, setObs] = useState("");
  const [terminar, setTerminar] = useState(false);
  const [palavra, setPalavra] = useState("");
  // Dia da inseminação marcada (pode mudar-se, e passa a ser a próxima consulta).
  const [diaIns, setDiaIns] = useState<string | null>(null);

  // Dias mudados nas marcações automáticas (id da tarefa → dia).
  const [mudadas, setMudadas] = useState<Record<number, string>>({});

  // Ao abrir: se já há uma consulta marcada, começa nela (muda-se em vez de criar outra).
  const marcada = q.data?.marcada;
  useEffect(() => {
    if (!aberto) return;
    setMudadas({});
    setData(marcada?.data ?? null);
    setObs(marcada?.observacoes ?? "");
    setTerminar(false);
    setPalavra("");
    setDiaIns(q.data?.inseminar?.data ?? null);
  }, [aberto, marcada?.data, marcada?.observacoes, q.data?.inseminar?.data]);

  const voltar = onVoltar ?? onClose;
  const atualizar = () => {
    for (const k of [["animal", animalId], ["trabalho"], ["dashboard"]]) queryClient.invalidateQueries({ queryKey: k });
  };
  const tarefasMudadas = Object.entries(mudadas).map(([id, d]) => ({ id: Number(id), data: d }));
  const confirmarAuto = useMutation({
    mutationFn: () => api(`/animais/${animalId}/proxima-consulta/automaticas`, "PUT", { tarefas: tarefasMudadas }),
    onSuccess: () => {
      atualizar();
      notifySuccess(t("web.next_visit.auto_saved"));
      onClose();
    },
    onError: notifyError,
  });
  const marcar = useMutation({
    mutationFn: async () => {
      if (tarefasMudadas.length) await api(`/animais/${animalId}/proxima-consulta/automaticas`, "PUT", { tarefas: tarefasMudadas });
      return api(`/animais/${animalId}/proxima-consulta`, "PUT", { data, observacoes: obs });
    },
    onSuccess: () => {
      atualizar();
      notifySuccess(t("web.next_visit.saved", { data: dayjs(data).format("DD/MM/YYYY") }));
      onClose();
    },
    onError: notifyError,
  });
  const usarInseminacao = useMutation({
    mutationFn: () => api(`/animais/${animalId}/proxima-consulta/inseminacao`, "PUT", { data: diaIns }),
    onSuccess: () => {
      atualizar();
      notifySuccess(t("web.next_visit.insemination_saved", { data: dayjs(diaIns).format("DD/MM/YYYY") }));
      onClose();
    },
    onError: notifyError,
  });
  const fim = useMutation({
    mutationFn: () => api(`/animais/${animalId}/terminar-consultas`, "POST", { confirmacao: palavra }),
    onSuccess: () => {
      atualizar();
      notifySuccess(t("web.next_visit.ended"));
      onClose();
    },
    onError: notifyError,
  });

  const amanha = dayjs().add(1, "day").startOf("day");
  const diasEscolhidos = data ? dayjs(data).startOf("day").diff(dayjs().startOf("day"), "day") : null;
  const palavraCerta = palavra.trim().toUpperCase() === PALAVRA;
  const titulo = t("web.next_visit.title", { name: nome });

  const ins = q.data?.inseminar;
  const todas = (q.data?.outras ?? []).filter((o) => !(ins && o.tipo === "inseminar"));
  const outras = todas.filter((o) => !TRATAMENTOS.includes(o.tipo));
  const tratamentos = todas.filter((o) => TRATAMENTOS.includes(o.tipo));
  const hoje = dayjs().startOf("day");
  const diaDe = (o: { id: number; data: string }) => mudadas[o.id] ?? o.data;
  const mudar = (id: number, d: string | null) => d && setMudadas((m) => ({ ...m, [id]: d }));
  // Já há marcações automáticas: confirmam-se (com os dias mudados) sem marcar outra consulta.
  const automaticas = outras.length > 0;
  const nomeTarefa = (o: { tipo: string; motivo: string | null }) =>
    o.tipo === "tratamento" && o.motivo ? o.motivo.replace(/^Tratamento:\s*/, "") : t(`web.task.${o.tipo}`);
  const jaTratamentos = !!tratamentos.length && (
    <div>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {t("web.next_visit.already")}:
      </Typography.Text>{" "}
      {tratamentos.map((o) => `${nomeTarefa(o)} ${dayjs(o.data).format("DD/MM")}`).join(" · ")}
    </div>
  );
  const textoMarcada = marcada && t("web.next_visit.current", { data: dayjs(marcada.data).format("DD/MM/YYYY") });
  // Receptora sem embrião ao D10+: sugere-se PG (marca-se no TX ou define-se a próxima consulta).
  const pg = q.data?.receptora?.sugerir_pg && t("web.embryo.pg_alert", { n: q.data.receptora.dia });


  if (isMobile)
    return (
      <Popup visible={aberto} onMaskClick={voltar} bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: "14px 16px", paddingBottom: "calc(14px + env(safe-area-inset-bottom))" }}>
        <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 10 }}>{terminar ? t("web.next_visit.end_title") : titulo}</div>
        {terminar ? (
          <>
            <div style={{ fontSize: 13, color: "#666", marginBottom: 10 }}>{t("web.next_visit.end_text")}</div>
            <MInput value={palavra} onChange={setPalavra} placeholder={PALAVRA} style={{ border: "1px solid #ddd", borderRadius: 6, padding: "6px 10px" }} />
            <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
              <MButton block onClick={() => setTerminar(false)}>
                {t("web.next_visit.end_back")}
              </MButton>
              <MButton block color="danger" disabled={!palavraCerta} loading={fim.isPending} onClick={() => fim.mutate()}>
                {t("web.next_visit.end_ok")}
              </MButton>
            </div>
          </>
        ) : (
          <>
            {pg && <div style={{ background: "#fff7e6", border: "1px solid #ffd591", borderRadius: 8, padding: 10, marginBottom: 10, fontSize: 13 }}>{pg}</div>}
            {jaTratamentos && <div style={{ fontSize: 13, marginBottom: 8 }}>{jaTratamentos}</div>}
            {automaticas && (
              <>
                <div style={{ fontSize: 13, color: "#666", marginBottom: 4 }}>{t("web.next_visit.auto")}</div>
                <List style={{ margin: "0 -16px 8px" }}>
                  {outras.map((o) => (
                    <List.Item key={o.id} prefix={<span style={{ width: 120, display: "inline-block", fontSize: 14 }}>{nomeTarefa(o)}</span>}>
                      <DataCampo value={diaDe(o)} onChange={(v) => mudar(o.id, v)} min={hoje.toDate()} />
                    </List.Item>
                  ))}
                </List>
                <MButton block color="primary" loading={confirmarAuto.isPending} disabled={!!data && data !== marcada?.data} onClick={() => confirmarAuto.mutate()}>
                  {t("web.next_visit.auto_ok")}
                </MButton>
                <div style={{ fontSize: 13, color: "#999", margin: "12px 0 4px" }}>{t("web.next_visit.auto_or")}</div>
              </>
            )}
            {ins && diaIns && (
              <div style={{ background: "#fff1f0", border: "1px solid #ffccc7", borderRadius: 8, padding: 10, marginBottom: 12 }}>
                <div style={{ fontWeight: 600 }}>{t("web.next_visit.insemination", { data: dayjs(diaIns).format("DD/MM/YYYY") })}</div>
                <div style={{ fontSize: 12, color: "#666", margin: "4px 0 6px" }}>{t("web.next_visit.insemination_help")}</div>
                <DataCampo value={diaIns} onChange={(v) => v && setDiaIns(v)} min={hoje.toDate()} />
                <MButton block color="danger" fill="outline" loading={usarInseminacao.isPending} style={{ marginTop: 8 }} onClick={() => usarInseminacao.mutate()}>
                  {t("web.next_visit.insemination_ok")}
                </MButton>
                <div style={{ fontSize: 12, color: "#999", marginTop: 10 }}>{t("web.next_visit.or_other")}</div>
              </div>
            )}
            {textoMarcada && <div style={{ fontSize: 13, color: "var(--adm-color-primary)", marginBottom: 8 }}>{textoMarcada}</div>}
            <div style={{ fontSize: 13, color: "#999", marginBottom: 6 }}>{t("web.next_visit.in")}</div>
            <Selector
              columns={7}
              options={DIAS.map((n) => ({ label: String(n), value: n }))}
              value={diasEscolhidos !== null && DIAS.includes(diasEscolhidos) ? [diasEscolhidos] : []}
              onChange={(v) => v[0] && setData(dayjs().add(v[0], "day").format(FMT))}
              style={{ "--padding": "8px 0" } as React.CSSProperties}
            />
            <List style={{ margin: "10px -16px 0", "--border-top": "none" } as React.CSSProperties}>
              <List.Item prefix={<span style={{ width: 90, display: "inline-block" }}>{t("web.next_visit.date")}</span>}>
                <DataCampo value={data} onChange={setData} min={amanha.toDate()} placeholder={t("web.next_visit.date_required")} />
              </List.Item>
              <List.Item prefix={<span style={{ width: 90, display: "inline-block" }}>{t("web.next_visit.notes")}</span>}>
                <MInput value={obs} onChange={setObs} maxLength={300} placeholder={t("web.next_visit.notes_placeholder")} clearable />
              </List.Item>
            </List>
            <MButton
              block
              color="primary"
              fill={automaticas ? "outline" : "solid"}
              disabled={!data}
              loading={marcar.isPending}
              onClick={() => marcar.mutate()}
              style={{ marginTop: 12 }}
            >
              {t("web.next_visit.save")}
            </MButton>
            <MButton block fill="outline" onClick={voltar} style={{ marginTop: 8 }}>
              {t("web.next_visit.back")}
            </MButton>
            {q.data?.pode_terminar && (
              <div style={{ textAlign: "center", marginTop: 14 }}>
                <a style={{ color: "var(--adm-color-danger)", fontSize: 13 }} onClick={() => setTerminar(true)}>
                  {t("web.next_visit.end_link")}
                </a>
              </div>
            )}
          </>
        )}
      </Popup>
    );

  return (
    <Modal
      open={aberto}
      title={terminar ? t("web.next_visit.end_title") : titulo}
      closable={false}
      onCancel={voltar}
      width={480}
      footer={
        terminar ? (
          <Flex justify="end" gap={8}>
            <Button onClick={() => setTerminar(false)}>{t("web.next_visit.end_back")}</Button>
            <Button danger type="primary" disabled={!palavraCerta} loading={fim.isPending} onClick={() => fim.mutate()}>
              {t("web.next_visit.end_ok")}
            </Button>
          </Flex>
        ) : (
          <Flex justify="space-between" align="center">
            {q.data?.pode_terminar ? (
              <Button type="link" danger style={{ paddingInline: 0 }} onClick={() => setTerminar(true)}>
                {t("web.next_visit.end_link")}
              </Button>
            ) : (
              <span />
            )}
            <Flex gap={8}>
              <Button onClick={voltar}>{t("web.next_visit.back")}</Button>
              {automaticas && (
                <Button
                  type="primary"
                  disabled={!!data && data !== marcada?.data}
                  loading={confirmarAuto.isPending}
                  onClick={() => confirmarAuto.mutate()}
                >
                  {t("web.next_visit.auto_ok")}
                </Button>
              )}
              <Button type={automaticas ? "default" : "primary"} disabled={!data} loading={marcar.isPending} onClick={() => marcar.mutate()}>
                {t("web.next_visit.save")}
              </Button>
            </Flex>
          </Flex>
        )
      }
    >
      {terminar ? (
        <Flex vertical gap={12}>
          <Typography.Paragraph style={{ margin: 0 }}>{t("web.next_visit.end_text")}</Typography.Paragraph>
          <Input value={palavra} onChange={(e) => setPalavra(e.target.value)} placeholder={PALAVRA} autoFocus />
        </Flex>
      ) : (
        <Flex vertical gap={12}>
          {jaTratamentos}
          {automaticas && (
            <div>
              <Typography.Text type="secondary">{t("web.next_visit.auto")}</Typography.Text>
              <Flex vertical gap={6} style={{ marginTop: 6 }}>
                {outras.map((o) => (
                  <Flex key={o.id} justify="space-between" align="center" gap={8}>
                    <Typography.Text>{nomeTarefa(o)}</Typography.Text>
                    <DatePicker
                      format={FORMATO_DATA}
                      allowClear={false}
                      value={dayjs(diaDe(o))}
                      disabledDate={(d: Dayjs) => d.isBefore(hoje, "day")}
                      onChange={(d) => mudar(o.id, d ? d.format(FMT) : null)}
                    />
                  </Flex>
                ))}
              </Flex>
              <Typography.Text type="secondary" style={{ display: "block", marginTop: 10 }}>
                {t("web.next_visit.auto_or")}
              </Typography.Text>
            </div>
          )}
          {ins && diaIns && (
            <Alert
              type="error"
              showIcon
              title={t("web.next_visit.insemination", { data: dayjs(diaIns).format("DD/MM/YYYY") })}
              description={
                <Flex vertical gap={8}>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("web.next_visit.insemination_help")}
                  </Typography.Text>
                  <Flex gap={8} wrap>
                    <DatePicker
                      format={FORMATO_DATA}
                      allowClear={false}
                      value={dayjs(diaIns)}
                      disabledDate={(d: Dayjs) => d.isBefore(hoje, "day")}
                      onChange={(d) => d && setDiaIns(d.format(FMT))}
                    />
                    <Button danger loading={usarInseminacao.isPending} onClick={() => usarInseminacao.mutate()}>
                      {t("web.next_visit.insemination_ok")}
                    </Button>
                  </Flex>
                </Flex>
              }
            />
          )}
          {ins && <Typography.Text type="secondary">{t("web.next_visit.or_other")}</Typography.Text>}
          {pg && <Alert type="warning" showIcon title={pg} />}
          {textoMarcada && <Alert type="info" showIcon title={textoMarcada} />}
          <div>
            <Typography.Text type="secondary">{t("web.next_visit.in")}</Typography.Text>
            <Segmented
              block
              style={{ marginTop: 4 }}
              options={DIAS.map((n) => ({ label: t("web.next_visit.days", { n }), value: n }))}
              value={diasEscolhidos !== null && DIAS.includes(diasEscolhidos) ? diasEscolhidos : (null as unknown as number)}
              onChange={(n) => setData(dayjs().add(n, "day").format(FMT))}
            />
          </div>
          <div>
            <Typography.Text type="secondary">{t("web.next_visit.date")}</Typography.Text>
            <DatePicker
              format={FORMATO_DATA}
              allowClear={false}
              style={{ width: "100%", marginTop: 4 }}
              value={data ? dayjs(data) : null}
              placeholder={t("web.next_visit.date_required")}
              disabledDate={(d: Dayjs) => d.isBefore(amanha, "day")}
              onChange={(d) => setData(d ? d.format(FMT) : null)}
            />
          </div>
          <div>
            <Typography.Text type="secondary">{t("web.next_visit.notes")}</Typography.Text>
            <Input
              style={{ marginTop: 4 }}
              value={obs}
              maxLength={300}
              onChange={(e) => setObs(e.target.value)}
              placeholder={t("web.next_visit.notes_placeholder")}
            />
          </div>
        </Flex>
      )}
    </Modal>
  );
}
