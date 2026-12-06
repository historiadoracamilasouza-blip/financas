/*
 * Service worker: deixa o app abrir sem internet e envia a fila de
 * lançamentos para a planilha quando a conexão volta (mesmo com o app fechado).
 *
 * Ao publicar uma versão nova do app, aumente o número em VERSAO.
 */
importScripts('db.js');

const VERSAO = 'v1';
const CACHE = 'minhas-financas-' + VERSAO;
const ARQUIVOS = [
  './', 'index.html', 'styles.css', 'app.js', 'db.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(nomes => Promise.all(nomes.filter(n => n !== CACHE).map(n => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

/* Arquivos do app: tenta a rede (para pegar atualizações) e, se demorar
   ou não houver internet, usa a cópia guardada. A planilha não passa por aqui. */
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const guardado = await cache.match(req, { ignoreSearch: true });
    try {
      const rede = fetch(req).then(resp => {
        if (resp.ok) cache.put(req, resp.clone());
        return resp;
      });
      if (!guardado) return await rede;
      const tempo = new Promise(resolve => setTimeout(() => resolve(guardado), 2500));
      return await Promise.race([rede, tempo]);
    } catch (err) {
      return guardado || (req.mode === 'navigate' ? cache.match('index.html') : Response.error());
    }
  })());
});

async function avisarApp() {
  const janelas = await self.clients.matchAll({ includeUncontrolled: true });
  janelas.forEach(j => j.postMessage('sincronizado'));
}

/* Disparado pelo Android quando a internet volta. Se falhar,
   o próprio Android tenta de novo mais tarde. */
self.addEventListener('sync', e => {
  if (e.tag === 'enviar-fila') e.waitUntil(enviarFila().then(avisarApp));
});
