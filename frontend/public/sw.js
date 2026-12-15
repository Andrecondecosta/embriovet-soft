// EquiCore: guarda os ecrãs da app no aparelho para abrir sem rede.
// Os dados não passam por aqui (a app guarda-os à parte e trata da fila).
// A versão vem no endereço (/sw.js?v=...): cada versão nova da app instala
// tudo de novo e apaga a anterior.
const VERSAO = new URL(self.location.href).searchParams.get("v") || "0";
const CACHE = `equicore-${VERSAO}`;

async function ficheirosDaApp() {
  const fic = ["/", "/manifest.webmanifest", "/icone-192.png", "/icone-512.png"];
  try {
    const m = await (await fetch("/.vite/manifest.json", { cache: "no-store" })).json();
    for (const v of Object.values(m)) {
      fic.push("/" + v.file);
      (v.css || []).forEach((x) => fic.push("/" + x));
      (v.assets || []).forEach((x) => fic.push("/" + x));
    }
  } catch (e) {
    // sem a lista: guarda-se o que for sendo aberto
  }
  return [...new Set(fic)];
}

self.addEventListener("install", (e) => {
  e.waitUntil(
    (async () => {
      const c = await caches.open(CACHE);
      // Um a um: se um falhar, os outros ficam.
      await Promise.all(
        (await ficheirosDaApp()).map((f) =>
          fetch(f, { cache: "no-store" })
            .then((r) => r.ok && c.put(f, r))
            .catch(() => {}),
        ),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("equicore-") && k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  // Páginas: da rede (a versão mais nova); sem rede, a guardada.
  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request)
        .then((r) => {
          const copia = r.clone();
          if (r.ok) caches.open(CACHE).then((c) => c.put("/", copia));
          return r;
        })
        .catch(() => caches.match("/")),
    );
    return;
  }
  // Ficheiros da app (têm a versão no nome): do aparelho; senão da rede, e guarda.
  e.respondWith(
    caches.match(e.request).then(
      (guardado) =>
        guardado ||
        fetch(e.request).then((r) => {
          if (r.ok && (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icone-"))) {
            const copia = r.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copia));
          }
          return r;
        }),
    ),
  );
});
