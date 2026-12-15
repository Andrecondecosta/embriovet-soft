import "./styles.css";

import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { unstableSetRender } from "antd-mobile";

import { App } from "./App";
import { ApiError } from "./api/client";

// O antd-mobile abre janelas por código (Dialog.confirm, Toast) e, com o
// React 19, precisa que lhe digam como as desenhar.
unstableSetRender((node, container) => {
  const c = container as Element & { _raiz?: Root };
  c._raiz ??= createRoot(c);
  c._raiz.render(node);
  return async () => {
    await new Promise((r) => setTimeout(r, 0));
    c._raiz?.unmount();
  };
});

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      // Sem rede, os pedidos correm na mesma: a API responde com a cópia
      // guardada no aparelho (e as gravações vão para a fila).
      networkMode: "always",
      // Erros de permissão/sessão não se resolvem a repetir; sem rede também não.
      retry: (n, err) => !(err instanceof ApiError && err.status < 500) && !(err instanceof TypeError) && n < 2,
    },
    mutations: { networkMode: "always" },
  },
});

// App instalável e que abre sem rede (public/sw.js guarda os ecrãs no aparelho).
if ("serviceWorker" in navigator && import.meta.env.PROD)
  window.addEventListener("load", () => void navigator.serviceWorker.register(`/sw.js?v=${__VERSAO__}`));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
