import { useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { List, NavBar, Popup, TabBar } from "antd-mobile";
import { EllipsisOutlined, LogoutOutlined } from "@ant-design/icons";

import { api } from "../api/client";
import type { User } from "../api/types";
import { useT } from "../i18n/I18n";
import { BrandMark, ProductSignature, useBrand } from "./Brand";
import { NAV, navDe } from "./Shell";
import { BarraOffline } from "./BarraOffline";
import { limparRespostas } from "../offline/db";

// Barra de baixo: só cabem 5 — as 4 primeiras secções do menu do computador,
// pela mesma ordem; as restantes ficam em "Mais" (também pela mesma ordem).
// Calculada só ao desenhar: Shell importa este ficheiro e vice-versa, e ao
// carregar o módulo o NAV ainda não existe (dava a página em branco).
const barra = () => NAV.slice(0, 4).map((n) => n.path);
const CURTOS: Record<string, string> = { "/stock-semen": "Stock" };

/** Título da barra de cima e se tem botão "voltar" (páginas dentro de páginas). */
function tituloDaRota(pathname: string, t: (k: string) => string): { titulo: string; voltar: boolean } {
  if (pathname === "/stock-semen/novo") return { titulo: t("web.stock.add"), voltar: true };
  if (pathname === "/stock-semen/importar") return { titulo: t("import.title"), voltar: true };
  if (pathname === "/trabalho-diario/inseminacao") return { titulo: t("web.insem.title"), voltar: true };
  if (pathname.startsWith("/animais/")) return { titulo: t("web.stays.form.animal"), voltar: true };
  const n = [...NAV, { path: "/faturacao", label: "web.nav.faturacao" }].find((x) => pathname.startsWith(x.path));
  return { titulo: n ? t(n.label) : "", voltar: false };
}

/**
 * Moldura da app no telemóvel (Ant Design Mobile): barra de título em cima
 * e barra de navegação em baixo, à mão do polegar — como numa app nativa.
 */
export function MobileShell({ user }: { user: User }) {
  const t = useT();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const { company_name } = useBrand();
  const [mais, setMais] = useState(false);
  const BARRA = barra();

  const { titulo, voltar } = tituloDaRota(pathname, t);
  // Fora das páginas da barra nenhum separador fica ativo: assim tocar em
  // "Mais" volta a abrir o menu (com "mais" ativo, o toque não fazia nada).
  const ativo = BARRA.find((p) => pathname.startsWith(p)) ?? (mais ? "mais" : "");

  const logout = async () => {
    try {
      await api("/auth/logout", "POST");
    } finally {
      await limparRespostas();
      // Recarrega a app do zero: nada da sessão anterior fica em memória
      // (limpar a cache à mão deixava o ecrã igual até recarregar).
      queryClient.clear();
      window.location.replace("/");
    }
  };

  return (
    <div style={{ height: "100dvh", display: "flex", flexDirection: "column", background: "#f5f5f5" }}>
      <NavBar
        back={voltar ? "" : null}
        onBack={() => navigate(-1)}
        style={{ background: "#fff", borderBottom: "1px solid #eee", flexShrink: 0, "--height": "46px" } as React.CSSProperties}
      >
        {titulo}
      </NavBar>
      <BarraOffline />

      <div data-scroll-raiz style={{ flex: 1, overflowY: "auto", WebkitOverflowScrolling: "touch" }}>
        <Outlet />
      </div>

      <TabBar
        activeKey={ativo}
        onChange={(k) => (k === "mais" ? setMais(true) : navigate(k))}
        safeArea
        style={{ background: "#fff", borderTop: "1px solid #eee", flexShrink: 0 }}
      >
        {NAV.filter((n) => BARRA.includes(n.path)).map((n) => (
          <TabBar.Item key={n.path} icon={n.icon} title={CURTOS[n.path] ?? t(n.label)} />
        ))}
        <TabBar.Item key="mais" icon={<EllipsisOutlined />} title={t("web.nav.more")} />
      </TabBar>

      <Popup
        visible={mais}
        onMaskClick={() => setMais(false)}
        onClose={() => setMais(false)}
        bodyStyle={{ borderTopLeftRadius: 12, borderTopRightRadius: 12, paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "16px 16px 8px" }}>
          <BrandMark size={32} />
          <div>
            <div style={{ fontWeight: 600 }}>{company_name}</div>
            <div style={{ fontSize: 11, color: "#999" }}>
              {user.nome || user.username} · {user.nivel}
            </div>
          </div>
        </div>
        <List>
          {navDe(user).filter((n) => !BARRA.includes(n.path)).map((n) => (
            <List.Item
              key={n.path}
              prefix={n.icon}
              onClick={() => {
                setMais(false);
                navigate(n.path);
              }}
              arrow
            >
              {t(n.label)}
            </List.Item>
          ))}
          <List.Item prefix={<LogoutOutlined />} onClick={logout} style={{ color: "#ff3141" }}>
            {t("header.logout")}
          </List.Item>
        </List>
        <div style={{ textAlign: "center", padding: 12 }}>
          <ProductSignature />
        </div>
      </Popup>
    </div>
  );
}
