import { useState } from "react";
import dayjs from "dayjs";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Alert, Button, Card, Flex, Spin, Tabs, Tag, Typography } from "antd";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Button as MButton, CapsuleTabs, DotLoading, ErrorBlock } from "antd-mobile";

import { useT } from "../../i18n/I18n";
import { useIsMobile } from "../../components/responsive";
import { useErrorMessage } from "../../components/errors";
import { useAnimal, useReprodutivo, type Animal } from "./api";
import { TagReprodutivo } from "../../components/EstadoReprodutivo";
import { RegistarSaida } from "../estadias/EstadiasPage";
import { MudarTipo, destinos, rotuloDestino, type EntradaAberta } from "../estadias/MudarTipo";
import type { Estadia } from "../estadias/api";
import { ResumoTab } from "./ResumoTab";
import { RegistoClinico } from "./RegistoClinico";
import { ProximaConsulta, useEstadoConsulta } from "./ProximaConsulta";
import { AposOvulacao } from "./AposOvulacao";
import { TagCiclo } from "../../components/CicloReceptora";
import { LocalizacaoExterna } from "./Localizacao";
import { AlertasTab, EstadiasAnimalTab, FertilidadeTab, ProducaoTab, ReprodutivoTab } from "./OutrosTabs";

/** Separadores da ficha — como a app atual, variam com o tipo do animal. */
function separadores(animal: Animal, onConsulta: (ovulacao: string | null, voltar?: () => void) => void) {
  if (animal.tipo === "garanhao")
    return [
      { id: "resumo", label: "web.animal.tab.summary", el: <ResumoTab animal={animal} /> },
      { id: "producao", label: "web.animal.tab.production", el: <ProducaoTab animal={animal} /> },
      { id: "fertilidade", label: "web.animal.tab.fertility", el: <FertilidadeTab animal={animal} /> },
      { id: "alertas", label: "web.animal.tab.alerts", el: <AlertasTab animal={animal} /> },
    ];
  return [
    { id: "resumo", label: "web.animal.tab.summary", el: <ResumoTab animal={animal} /> },
    { id: "diario", label: "web.animal.tab.clinical", el: <RegistoClinico animal={animal} onConsulta={onConsulta} /> },
    { id: "reprodutivo", label: "web.animal.tab.reproductive", el: <ReprodutivoTab animal={animal} /> },
    { id: "estadias", label: "web.animal.tab.stays", el: <EstadiasAnimalTab animal={animal} /> },
  ];
}

/** Ficha do animal — equivalente a `animal_page.py`. */
export function AnimalPage() {
  const t = useT();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const errorMessage = useErrorMessage();
  const id = Number(useParams().id);
  const [params, setParams] = useSearchParams();
  const q = useAnimal(id);
  const animal = q.data;
  // Estado reprodutivo à vista (a pergunta do dono, sem abrir o historial).
  const ultima = useReprodutivo(id).data?.inseminacoes[0];
  // Registar saída também a partir da ficha (no telemóvel só havia o deslizar na lista).
  const [saida, setSaida] = useState<Estadia | null>(null);
  const [mudarTipo, setMudarTipo] = useState<EntradaAberta | null>(null);
  // Próxima consulta: abre sozinha depois de gravar uma consulta.
  const [proxima, setProxima] = useState(false);
  // "Voltar à consulta" (reabre a consulta acabada de gravar), se veio de uma.
  const [voltarConsulta, setVoltarConsulta] = useState<{ fn: () => void } | null>(null);
  // Consulta com ovulação: antes, o quadro do passo seguinte (dia da ovulação).
  const [ovulacao, setOvulacao] = useState<string | null>(null);
  const consulta = useEstadoConsulta(id, !!animal && animal.tipo !== "garanhao").data;

  if (q.isError)
    return isMobile ? (
      <ErrorBlock status="empty" title={errorMessage(q.error)} description="" />
    ) : (
      <Alert type="error" showIcon title={errorMessage(q.error)} />
    );
  if (!animal)
    return isMobile ? (
      <div style={{ textAlign: "center", padding: 48 }}>
        <DotLoading color="primary" />
      </div>
    ) : (
      <Spin style={{ display: "block", margin: 48 }} />
    );

  const tabs = separadores(animal, (ov, voltar) => {
    setVoltarConsulta(voltar ? { fn: voltar } : null);
    if (ov) setOvulacao(ov);
    else setProxima(true);
  });
  const abrirProxima = () => {
    setVoltarConsulta(null);
    setProxima(true);
  };
  const tab = tabs.find((x) => x.id === params.get("tab"))?.id ?? "resumo";
  const mudar = (v: string) => setParams((p) => (v === "resumo" ? p.delete("tab") : p.set("tab", v), p), { replace: true });
  const etiquetas = (
    <>
      <Tag>{t(`web.stays.animal.${animal.tipo}`)}</Tag>
      {animal.estadia_ativa !== null &&
        (animal.estadia_tipo === "externo" ? (
          <Tag>{t("web.stays.kind.externo")}</Tag>
        ) : (
          <Tag color="blue">{t("web.stays.in_clinic")}</Tag>
        ))}
      {consulta?.terminadas && <Tag>{t("web.next_visit.tag_ended")}</Tag>}
      <TagCiclo c={consulta?.receptora} />
      {/* Transferência de embrião marcada: abre a página das receptoras. */}
      {consulta?.outras
        .filter((o) => o.tipo === "transferencia_embriao")
        .slice(0, 1)
        .map((o) => (
          <Tag key="te" color="purple" style={{ cursor: "pointer" }} onClick={() => navigate(`/animais/${animal.id}/transferencia`)}>
            {t("web.task.transferencia_embriao")} {dayjs(o.data).format("DD/MM")}
          </Tag>
        ))}
      {consulta?.falta && (
        <Tag color="red" style={{ cursor: "pointer" }} onClick={abrirProxima}>
          {t("web.next_visit.tag_missing")}
        </Tag>
      )}
      {animal.tipo !== "garanhao" && ultima && (
        <TagReprodutivo
          r={{ data_inseminacao: ultima.data_inseminacao, resultado: ultima.resultado, ultimo_dg: ultima.ultimo_dg }}
        />
      )}
    </>
  );

  const abrirSaida = () => {
    if (animal.estadia_ativa !== null) setSaida({ id: animal.estadia_ativa, animal: animal.nome } as Estadia);
  };
  // Mudar para interno / externo (ex.: acompanhada em casa e depois internada).
  const paraOnde = animal.estadia_ativa !== null ? destinos(animal.estadia_tipo) : [];
  const abrirMudarTipo = (para: EntradaAberta["para"]) => {
    if (animal.estadia_ativa !== null && animal.estadia_tipo)
      setMudarTipo({ id: animal.estadia_ativa, animal: animal.nome, tipo: animal.estadia_tipo, para });
  };
  const botaoSaida =
    animal.estadia_ativa !== null &&
    (isMobile ? (
      <div style={{ display: "flex", gap: 8, margin: "4px 0 8px" }}>
        {paraOnde.map((p) => (
          <MButton key={p} size="small" fill="outline" onClick={() => abrirMudarTipo(p)}>
            {rotuloDestino(t, p)}
          </MButton>
        ))}
        <MButton size="small" fill="outline" onClick={abrirSaida}>
          {t("web.stays.register_exit")}
        </MButton>
      </div>
    ) : (
      <>
        {paraOnde.map((p) => (
          <Button key={p} onClick={() => abrirMudarTipo(p)}>
            {rotuloDestino(t, p)}
          </Button>
        ))}
        <Button onClick={abrirSaida}>{t("web.stays.register_exit")}</Button>
      </>
    ));
  const janelaSaida = (
    <>
      <RegistarSaida estadia={saida} onClose={() => setSaida(null)} />
      <MudarTipo entrada={mudarTipo} onClose={() => setMudarTipo(null)} />
      {animal.tipo !== "garanhao" && <ProximaConsulta
          animalId={animal.id}
          nome={animal.nome}
          aberto={proxima}
          onClose={() => setProxima(false)}
          onVoltar={
            voltarConsulta
              ? () => {
                  setProxima(false);
                  setVoltarConsulta(null);
                  voltarConsulta.fn();
                }
              : undefined
          }
        />}
      {animal.tipo !== "garanhao" && (
        <AposOvulacao
          animalId={animal.id}
          nome={animal.nome}
          ovulacao={ovulacao}
          onClose={(feito) => {
            setOvulacao(null);
            // "Agora não": a próxima consulta continua obrigatória.
            if (!feito) setProxima(true);
          }}
        />
      )}
    </>
  );

  if (isMobile)
    return (
      <>
        {janelaSaida}
        <div style={{ background: "#fff", padding: "10px 12px 0" }}>
          <div style={{ fontSize: 17, fontWeight: 700 }}>{animal.nome}</div>
          <div style={{ margin: "4px 0 2px" }}>{etiquetas}</div>
          {animal.localizacao && <LocalizacaoExterna animalId={animal.id} loc={animal.localizacao} />}
          {botaoSaida}
        </div>
        <CapsuleTabs activeKey={tab} onChange={mudar} style={{ background: "#fff" }}>
          {tabs.map((x) => (
            <CapsuleTabs.Tab key={x.id} title={t(x.label)} />
          ))}
        </CapsuleTabs>
        {tabs.find((x) => x.id === tab)!.el}
      </>
    );

  return (
    <Card size="small">
      {janelaSaida}
      <Button type="link" icon={<ArrowLeftOutlined />} onClick={() => navigate(-1)} style={{ paddingInline: 0 }}>
        {t("web.common.back")}
      </Button>
      <Flex align="center" gap={10} wrap>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {animal.nome}
        </Typography.Title>
        {etiquetas}
        <div style={{ marginLeft: "auto" }}>{botaoSaida}</div>
      </Flex>
      {animal.localizacao && <LocalizacaoExterna animalId={animal.id} loc={animal.localizacao} />}
      <Tabs activeKey={tab} onChange={mudar} destroyOnHidden items={tabs.map((x) => ({ key: x.id, label: t(x.label), children: x.el }))} />
    </Card>
  );
}
