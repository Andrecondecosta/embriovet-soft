import { Card, Typography } from "antd";
import { List } from "antd-mobile";

import { useT } from "../../../i18n/I18n";
import { useIsMobile } from "../../../components/responsive";
import { dataCurta } from "../../../components/csv";
import type { EmbriaoCongelado } from "../../embrioes/api";

/** Embriões congelados numa célula do contentor (canister / andar). */
export function BlocoEmbrioes({ titulo, embrioes }: { titulo: string; embrioes: EmbriaoCongelado[] }) {
  const t = useT();
  const isMobile = useIsMobile();
  if (!embrioes.length) return null;
  const linha = (e: EmbriaoCongelado) =>
    [e.proprietario ?? t("common.no_owner"), `C${e.canister} · A${e.andar}`, `${t("web.embryo.frozen_on")} ${dataCurta(e.data_congelacao)}`].join(" · ");
  if (isMobile)
    return (
      <List header={titulo}>
        {embrioes.map((e) => (
          <List.Item key={e.id} description={linha(e)}>
            {t("web.embryo.state.recipient", { embriao: `${e.mae} × ${e.pai ?? "—"}` })}
          </List.Item>
        ))}
      </List>
    );
  return (
    <Card size="small" title={titulo}>
      {embrioes.map((e) => (
        <div key={e.id} style={{ padding: "4px 0" }}>
          <Typography.Text strong>{t("web.embryo.state.recipient", { embriao: `${e.mae} × ${e.pai ?? "—"}` })}</Typography.Text>
          <div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {linha(e)}
            </Typography.Text>
          </div>
        </div>
      ))}
    </Card>
  );
}
