import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import dayjs, { type Dayjs } from "dayjs";
import { AutoComplete, Button, DatePicker, Flex, Input, InputNumber, Modal, Segmented, Select, Space, Typography } from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { Button as MButton, Input as MInput, List, Popup, Selector, Stepper } from "antd-mobile";

import { api, ficouOffline } from "../../api/client";
import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { notifySuccess, useNotifyError } from "../../components/errors";
import { DataCampo, SeletorPesquisa } from "../../components/mobile";
import { FORMATO_DATA } from "../../components/datas";
import { useOpcoes } from "../stock/api";
import { ESTAGIOS, useReceberEmbrioes, type Estagio } from "./api";

const FMT = "YYYY-MM-DD";
const CANISTERS = Array.from({ length: 10 }, (_, i) => i + 1);
const DIAS = [6, 7, 8, 9];
interface Lugar {
  contentor_id: number | null;
  canister: number | null;
  andar: 1 | 2;
}

/**
 * Receber embriões de fora: proprietário, mãe e pai (de fora: escreve-se o
 * nome; ou escolhe-se um animal da app), data de congelação, dia em que
 * chegaram (a faturação conta daqui), origem, estágio, grau, dia do embrião
 * e o lugar de cada embrião no contentor.
 */
export function ReceberEmbrioes({ aberto, onClose }: { aberto: boolean; onClose: () => void }) {
  const t = useT();
  const isMobile = useIsMobile();
  const notifyError = useNotifyError();
  const receber = useReceberEmbrioes();
  const donos = useOpcoes("proprietarios", true);
  const contentores = useOpcoes("contentores", true);
  const garanhoes = useOpcoes("garanhoes", true);
  const eguas = useQuery({
    queryKey: ["animais", "eguas"],
    enabled: aberto,
    queryFn: () => api<{ id: number; nome: string; tipo: string }[]>("/animais/eguas"),
  });
  const [dono, setDono] = useState<number | null>(null);
  const [mae, setMae] = useState("");
  const [pai, setPai] = useState("");
  const [congelacao, setCongelacao] = useState<string | null>(null);
  const [entrada, setEntrada] = useState<string>(dayjs().format(FMT));
  const [origem, setOrigem] = useState("");
  const [estagio, setEstagio] = useState<Estagio | null>(null);
  const [grau, setGrau] = useState<number | null>(null);
  const [dia, setDia] = useState<number | null>(null);
  const [lugares, setLugares] = useState<Lugar[]>([{ contentor_id: null, canister: null, andar: 1 }]);

  useEffect(() => {
    if (!aberto) return;
    setDono(null);
    setMae("");
    setPai("");
    setCongelacao(null);
    setEntrada(dayjs().format(FMT));
    setOrigem("");
    setEstagio(null);
    setGrau(null);
    setDia(null);
    setLugares([{ contentor_id: null, canister: null, andar: 1 }]);
  }, [aberto]);

  // Mãe: se o nome é de uma égua da app, liga-se a ela; senão fica o nome.
  const maeApp = (eguas.data ?? []).find((e) => e.nome.toLowerCase() === mae.trim().toLowerCase());
  const lugaresOk = lugares.every((l) => l.contentor_id && l.canister);
  const pronto = !!dono && !!mae.trim() && !!pai.trim() && !!congelacao && !!entrada && lugaresOk && !dayjs(congelacao).isAfter(dayjs(entrada));
  const mudar = (i: number, x: Partial<Lugar>) => setLugares((ls) => ls.map((l, j) => (j === i ? { ...l, ...x } : l)));
  // Mais embriões: no mesmo lugar do último (muda-se se for preciso).
  const quantos = (n: number) =>
    setLugares((ls) => (n > ls.length ? [...ls, ...Array.from({ length: n - ls.length }, () => ({ ...ls[ls.length - 1] }))] : ls.slice(0, Math.max(n, 1))));

  const gravar = async () => {
    try {
      const r = await receber.mutateAsync({
        dono_id: dono!,
        mae_id: maeApp?.id ?? null,
        mae_nome: maeApp ? null : mae.trim(),
        pai_nome: pai.trim(),
        data_congelacao: congelacao!,
        data_entrada: entrada,
        origem: origem.trim() || null,
        estagio,
        grau,
        dia_embriao: dia,
        embrioes: lugares.map((l) => ({ contentor_id: l.contentor_id!, canister: l.canister!, andar: l.andar })),
      });
      if (!ficouOffline(r)) notifySuccess(t("web.embryo.received", { n: r.recebidos }));
      onClose();
    } catch (err) {
      notifyError(err);
    }
  };

  const opcoesDonos = (donos.data ?? []).map((d) => ({ value: d.id, label: d.nome }));
  const opcoesContentores = (contentores.data ?? []).map((c) => ({ value: c.id, label: c.nome }));
  const opcoesMae = (eguas.data ?? []).map((e) => ({ value: e.nome }));
  const opcoesPai = (garanhoes.data ?? []).map((g) => ({ value: g.nome }));
  const opcoesEstagio = ESTAGIOS.map((e) => ({ value: e, label: t(`web.embryo.stage.${e}`) }));
  const hoje = dayjs().endOf("day");

  if (isMobile)
    return (
      <Popup
        visible={aberto}
        onMaskClick={onClose}
        bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16, maxHeight: "90dvh", overflowY: "auto", paddingBottom: "calc(16px + env(safe-area-inset-bottom))" }}
      >
        <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 8 }}>{t("web.embryo.receive")}</div>
        <List style={{ margin: "0 -16px" }}>
          <List.Item title={t("web.embryo.owner")}>
            <SeletorPesquisa<number> titulo={t("web.embryo.owner")} value={dono} onChange={(v) => setDono(v ?? null)} opcoes={opcoesDonos} />
          </List.Item>
          <List.Item title={t("web.embryo.mother")} description={maeApp ? t("web.embryo.in_app") : mae.trim() && t("web.embryo.outside")}>
            <MInput value={mae} onChange={setMae} placeholder={t("web.embryo.mother_ph")} clearable />
          </List.Item>
          <List.Item title={t("web.embryo.father")}>
            <MInput value={pai} onChange={setPai} placeholder={t("web.embryo.father_ph")} clearable />
          </List.Item>
          <List.Item title={t("web.embryo.frozen_on")}>
            <DataCampo value={congelacao} onChange={setCongelacao} max={new Date()} placeholder={t("web.embryo.frozen_on")} />
          </List.Item>
          <List.Item title={t("web.embryo.arrived_on")}>
            <DataCampo value={entrada} onChange={(v) => v && setEntrada(v)} max={new Date()} />
          </List.Item>
          <List.Item title={t("web.embryo.origin")}>
            <MInput value={origem} onChange={setOrigem} placeholder={t("web.embryo.origin_ph")} clearable />
          </List.Item>
        </List>
        <div style={{ fontSize: 13, color: "#999", margin: "10px 0 6px" }}>{t("web.embryo.stage_label")}</div>
        <Selector columns={2} options={opcoesEstagio} value={estagio ? [estagio] : []} onChange={(v) => setEstagio((v[0] as Estagio) ?? null)} />
        <div style={{ fontSize: 13, color: "#999", margin: "10px 0 6px" }}>{t("web.embryo.grade")}</div>
        <Selector columns={4} options={[1, 2, 3, 4].map((n) => ({ value: n, label: String(n) }))} value={grau ? [grau] : []} onChange={(v) => setGrau(v[0] ?? null)} />
        <div style={{ fontSize: 13, color: "#999", margin: "10px 0 6px" }}>{t("web.embryo.day")}</div>
        <Selector columns={4} options={DIAS.map((n) => ({ value: n, label: `D${n}` }))} value={dia ? [dia] : []} onChange={(v) => setDia(v[0] ?? null)} />
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", margin: "14px 0 6px" }}>
          <span style={{ fontSize: 13, color: "#999" }}>{t("web.embryo.how_many")}</span>
          <Stepper min={1} max={50} value={lugares.length} onChange={(v) => quantos(v ?? 1)} />
        </div>
        {lugares.map((l, i) => (
          <div key={i} style={{ border: "1px solid #eee", borderRadius: 8, padding: 8, marginBottom: 8 }}>
            <div style={{ fontSize: 12, color: "#999", marginBottom: 4 }}>#{i + 1}</div>
            <SeletorPesquisa<number>
              titulo={t("web.embryo.container")}
              value={l.contentor_id}
              onChange={(v) => mudar(i, { contentor_id: v })}
              opcoes={opcoesContentores}
              placeholder={t("web.embryo.container")}
            />
            <Selector
              style={{ marginTop: 6, "--padding": "6px 0" } as React.CSSProperties}
              columns={5}
              showCheckMark={false}
              options={CANISTERS.map((n) => ({ value: n, label: `C${n}` }))}
              value={l.canister ? [l.canister] : []}
              onChange={(v) => v[0] && mudar(i, { canister: v[0] })}
            />
            <Selector
              style={{ marginTop: 6 }}
              columns={2}
              showCheckMark={false}
              options={[1, 2].map((n) => ({ value: n, label: t("web.embryo.floor", { n }) }))}
              value={[l.andar]}
              onChange={(v) => v[0] && mudar(i, { andar: v[0] as 1 | 2 })}
            />
          </div>
        ))}
        <MButton block color="primary" disabled={!pronto} loading={receber.isPending} onClick={gravar} style={{ marginTop: 8 }}>
          {t("web.embryo.receive_save", { n: lugares.length })}
        </MButton>
      </Popup>
    );

  return (
    <Modal
      open={aberto}
      onCancel={onClose}
      title={t("web.embryo.receive")}
      okText={t("web.embryo.receive_save", { n: lugares.length })}
      cancelText={t("web.common.cancel")}
      okButtonProps={{ disabled: !pronto }}
      confirmLoading={receber.isPending}
      onOk={gravar}
      width={720}
      destroyOnHidden
    >
      <Flex vertical gap={12}>
        <Flex gap={12} wrap>
          <div style={{ flex: "1 1 220px" }}>
            <Typography.Text type="secondary">{t("web.embryo.owner")}</Typography.Text>
            <Select showSearch optionFilterProp="label" style={{ width: "100%", marginTop: 4 }} value={dono} onChange={setDono} options={opcoesDonos} />
          </div>
          <div style={{ flex: "1 1 220px" }}>
            <Typography.Text type="secondary">{t("web.embryo.origin")}</Typography.Text>
            <Input style={{ marginTop: 4 }} value={origem} maxLength={200} onChange={(e) => setOrigem(e.target.value)} placeholder={t("web.embryo.origin_ph")} />
          </div>
        </Flex>
        <Flex gap={12} wrap>
          <div style={{ flex: "1 1 220px" }}>
            <Typography.Text type="secondary">{t("web.embryo.mother")}</Typography.Text>{" "}
            {mae.trim() && <Typography.Text type="secondary" style={{ fontSize: 12 }}>({maeApp ? t("web.embryo.in_app") : t("web.embryo.outside")})</Typography.Text>}
            <AutoComplete
              style={{ width: "100%", marginTop: 4 }}
              value={mae}
              onChange={setMae}
              options={opcoesMae}
              filterOption={(v, o) => (o?.value ?? "").toLowerCase().includes(v.toLowerCase())}
              placeholder={t("web.embryo.mother_ph")}
            />
          </div>
          <div style={{ flex: "1 1 220px" }}>
            <Typography.Text type="secondary">{t("web.embryo.father")}</Typography.Text>
            <AutoComplete
              style={{ width: "100%", marginTop: 4 }}
              value={pai}
              onChange={setPai}
              options={opcoesPai}
              filterOption={(v, o) => (o?.value ?? "").toLowerCase().includes(v.toLowerCase())}
              placeholder={t("web.embryo.father_ph")}
            />
          </div>
        </Flex>
        <Flex gap={12} wrap>
          <div style={{ flex: "1 1 200px" }}>
            <Typography.Text type="secondary">{t("web.embryo.frozen_on")}</Typography.Text>
            <DatePicker
              format={FORMATO_DATA}
              style={{ width: "100%", marginTop: 4 }}
              value={congelacao ? dayjs(congelacao) : null}
              disabledDate={(d: Dayjs) => d.isAfter(hoje)}
              onChange={(d) => setCongelacao(d ? d.format(FMT) : null)}
            />
          </div>
          <div style={{ flex: "1 1 200px" }}>
            <Typography.Text type="secondary">{t("web.embryo.arrived_on")}</Typography.Text>
            <DatePicker
              format={FORMATO_DATA}
              allowClear={false}
              style={{ width: "100%", marginTop: 4 }}
              value={dayjs(entrada)}
              disabledDate={(d: Dayjs) => d.isAfter(hoje)}
              onChange={(d) => d && setEntrada(d.format(FMT))}
            />
          </div>
        </Flex>
        <Flex gap={12} wrap align="end">
          <div>
            <Typography.Text type="secondary">{t("web.embryo.stage_label")}</Typography.Text>
            <Select
              allowClear
              style={{ width: 210, display: "block", marginTop: 4 }}
              value={estagio}
              onChange={(v) => setEstagio(v ?? null)}
              options={opcoesEstagio}
            />
          </div>
          <div>
            <Typography.Text type="secondary">{t("web.embryo.grade")}</Typography.Text>
            <Segmented
              style={{ display: "flex", marginTop: 4 }}
              value={grau ?? 0}
              onChange={(v) => setGrau(v ? Number(v) : null)}
              options={[{ value: 0, label: "—" }, ...[1, 2, 3, 4].map((n) => ({ value: n, label: String(n) }))]}
            />
          </div>
          <div>
            <Typography.Text type="secondary">{t("web.embryo.day")}</Typography.Text>
            <Segmented
              style={{ display: "flex", marginTop: 4 }}
              value={dia ?? 0}
              onChange={(v) => setDia(v ? Number(v) : null)}
              options={[{ value: 0, label: "—" }, ...DIAS.map((n) => ({ value: n, label: `D${n}` }))]}
            />
          </div>
        </Flex>
        <Flex justify="space-between" align="center">
          <Space>
            <Typography.Text type="secondary">{t("web.embryo.how_many")}</Typography.Text>
            <InputNumber min={1} max={50} value={lugares.length} onChange={(v) => quantos(v ?? 1)} style={{ width: 80 }} />
          </Space>
          <Button size="small" icon={<PlusOutlined />} onClick={() => quantos(lugares.length + 1)}>
            {t("web.embryo.add_one")}
          </Button>
        </Flex>
        {lugares.map((l, i) => (
          <Space key={i} wrap>
            <Typography.Text type="secondary">#{i + 1}</Typography.Text>
            <Select
              style={{ width: 160 }}
              placeholder={t("web.embryo.container")}
              value={l.contentor_id}
              onChange={(v) => mudar(i, { contentor_id: v })}
              options={opcoesContentores}
            />
            <Select
              style={{ width: 100 }}
              placeholder="Canister"
              value={l.canister}
              onChange={(v) => mudar(i, { canister: v })}
              options={CANISTERS.map((n) => ({ value: n, label: `C${n}` }))}
            />
            <Segmented
              value={l.andar}
              onChange={(v) => mudar(i, { andar: v as 1 | 2 })}
              options={[1, 2].map((n) => ({ value: n, label: t("web.embryo.floor", { n }) }))}
            />
            {lugares.length > 1 && (
              <Button type="text" danger icon={<DeleteOutlined />} onClick={() => setLugares((ls) => ls.filter((_, j) => j !== i))} />
            )}
          </Space>
        ))}
      </Flex>
    </Modal>
  );
}
