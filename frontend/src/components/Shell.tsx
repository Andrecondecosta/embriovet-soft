import { useEffect, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Avatar, Button, Drawer, Dropdown, Flex, Layout, Menu, Typography, theme } from "antd";
import {
  AppstoreOutlined,
  BarChartOutlined,
  CalendarOutlined,
  CarOutlined,
  DeploymentUnitOutlined,
  EuroOutlined,
  ExperimentOutlined,
  HomeOutlined,
  LineChartOutlined,
  LogoutOutlined,
  MenuOutlined,
  SettingOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";

import { api } from "../api/client";
import { veFaturacao, type User } from "../api/types";
import { useT } from "../i18n/I18n";
import { BrandMark, ProductSignature, useBrand } from "./Brand";
import { useIsMobile } from "./responsive";
import { MobileShell } from "./MobileShell";
import { BarraOffline } from "./BarraOffline";
import { limparRespostas } from "../offline/db";

// Os 7 sítios do menu da app atual (Pedido 7), pela mesma ordem, "Éguas" e "Embriões".
export const NAV = [
  { path: "/dashboard", label: "web.nav.dashboard", icon: <AppstoreOutlined /> },
  { path: "/eguas", label: "web.nav.eguas", icon: <UnorderedListOutlined /> },
  { path: "/estadias", label: "web.nav.estadias", icon: <HomeOutlined /> },
  { path: "/trabalho-diario", label: "web.nav.trabalho_diario", icon: <CalendarOutlined /> },
  { path: "/deslocacoes", label: "web.nav.deslocacoes", icon: <CarOutlined /> },
  { path: "/stock-semen", label: "web.nav.stock_semen", icon: <ExperimentOutlined /> },
  { path: "/embrioes", label: "web.nav.embrioes", icon: <DeploymentUnitOutlined /> },
  { path: "/atividade", label: "web.nav.atividade", icon: <LineChartOutlined /> },
  { path: "/relatorios", label: "web.nav.relatorios", icon: <BarChartOutlined /> },
  { path: "/definicoes", label: "web.nav.definicoes", icon: <SettingOutlined /> },
];
const FATURACAO = { path: "/faturacao", label: "web.nav.faturacao", icon: <EuroOutlined /> };

/** Menu deste utilizador: "Faturação" só para quem tem acesso (os outros
 *  nem a veem), antes das Definições. */
export const navDe = (user: User) => (veFaturacao(user) ? [...NAV.slice(0, -1), FATURACAO, NAV[NAV.length - 1]] : NAV);

export function Shell({ user }: { user: User }) {
  // No telemóvel, moldura de app (Ant Design Mobile); no resto, a de computador.
  return useIsMobile() ? <MobileShell user={user} /> : <DesktopShell user={user} />;
}

function DesktopShell({ user }: { user: User }) {
  const t = useT();
  const { company_name } = useBrand();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const { token } = theme.useToken();
  const [recolhido, setRecolhido] = useState(false);
  const [menuMovel, setMenuMovel] = useState(false);

  useEffect(() => setMenuMovel(false), [location.pathname]);

  const logout = async () => {
    try {
      await api("/auth/logout", "POST");
    } finally {
      // Os dados guardados no aparelho são da sessão (a fila do que falta
      // enviar fica: envia quando a mesma pessoa voltar a entrar).
      await limparRespostas();
      // Recarrega a app do zero: nada da sessão anterior fica em memória
      // (limpar a cache à mão deixava o ecrã igual até recarregar).
      queryClient.clear();
      window.location.replace("/");
    }
  };

  const nav = navDe(user);
  const ativo = nav.find((n) => location.pathname.startsWith(n.path))?.path;
  const menu = (
    <Menu
      theme="dark"
      mode="inline"
      selectedKeys={ativo ? [ativo] : []}
      items={nav.map((n) => ({ key: n.path, icon: n.icon, label: t(n.label) }))}
      onClick={({ key }) => navigate(key)}
    />
  );

  const marca = (comNome: boolean) => (
    <Flex align="center" gap={10} style={{ height: 48, padding: "0 16px", overflow: "hidden" }}>
      <BrandMark size={28} />
      {comNome && (
        <Typography.Text strong style={{ color: "#fff", whiteSpace: "nowrap" }} ellipsis>
          {company_name}
        </Typography.Text>
      )}
    </Flex>
  );

  const utilizador = (
    <Dropdown
      trigger={["click"]}
      menu={{
        items: [
          { key: "quem", label: `${user.nome || user.username} · ${user.nivel}`, disabled: true },
          { type: "divider" },
          { key: "sair", icon: <LogoutOutlined />, label: t("header.logout"), onClick: logout },
        ],
      }}
    >
      <Button type="text" style={{ paddingInline: 6, height: 40 }}>
        <Avatar size="small" style={{ background: token.colorPrimary }}>
          {(user.nome || user.username)[0]?.toUpperCase()}
        </Avatar>
        {!isMobile && (
          <span>
            <Typography.Text>{user.nome || user.username}</Typography.Text>{" "}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              ({user.nivel})
            </Typography.Text>
          </span>
        )}
      </Button>
    </Dropdown>
  );

  return (
    <Layout style={{ minHeight: "100vh" }}>
      {!isMobile && (
        <Layout.Sider
          width={220}
          collapsible
          collapsed={recolhido}
          onCollapse={setRecolhido}
          collapsedWidth={56}
          style={{ position: "sticky", top: 0, height: "100vh", overflow: "auto" }}
        >
          {marca(!recolhido)}
          {menu}
          {!recolhido && (
            <div style={{ position: "absolute", bottom: 60, left: 16 }}>
              <ProductSignature escuro />
            </div>
          )}
        </Layout.Sider>
      )}

      <Layout>
        <Layout.Header
          style={{
            background: token.colorBgContainer,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            position: "sticky",
            top: 0,
            zIndex: 10,
          }}
        >
          <Flex align="center" gap={8} style={{ minWidth: 0 }}>
            {isMobile && (
              <>
                <Button type="text" icon={<MenuOutlined />} onClick={() => setMenuMovel(true)} aria-label="Menu" />
                <BrandMark size={24} />
                <Typography.Text strong ellipsis>
                  {company_name}
                </Typography.Text>
              </>
            )}
          </Flex>
          {/* À direita mesmo quando o bloco da esquerda está vazio (computador). */}
          <div style={{ marginLeft: "auto" }}>{utilizador}</div>
        </Layout.Header>

        <Layout.Content style={{ padding: isMobile ? 8 : 16 }}>
          <BarraOffline />
          <Outlet />
        </Layout.Content>
      </Layout>

      {/* Telemóvel: o menu entra pela esquerda. */}
      <Drawer
        open={menuMovel}
        onClose={() => setMenuMovel(false)}
        placement="left"
        size={240}
        closable={false}
        styles={{ body: { padding: 0, background: "#001529", display: "flex", flexDirection: "column" } }}
      >
        {marca(true)}
        {menu}
        <div style={{ marginTop: "auto", padding: 16 }}>
          <ProductSignature escuro />
        </div>
      </Drawer>
    </Layout>
  );
}
