// Service Worker da Coletânea — download offline dentro do app.
//
// Estratégia (pra não quebrar a trava anti-cache / faixa amarela de novidade):
// - index.html / navegação / manifest: NETWORK-FIRST. Online, sempre busca a
//   versão nova no servidor (a faixa amarela continua funcionando); a cópia
//   em cache só é usada se estiver sem internet, pra o app abrir offline.
// - version.txt e sw.js: nunca interceptados, nunca em cache.
// - audio/*.mp3, capas/*.jpg, letras/*.txt: CACHE-FIRST somente se a pessoa
//   baixou aquela faixa explicitamente (botão de baixar). Se não baixou,
//   passa direto pra rede e NÃO guarda nada automaticamente.

var OFFLINE_CACHE = 'coletanea-offline-v1'; // faixas baixadas pela pessoa
var SHELL_CACHE = 'coletanea-shell-v1';     // só o esqueleto do app (fallback offline)

self.addEventListener('install', function (event) {
  // Semeia só o esqueleto (index + manifest) pra o app abrir sem internet.
  // Nenhuma faixa é pré-cacheada: música só entra se a pessoa baixar.
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then(function (cache) { return cache.addAll(['index.html', 'manifest.webmanifest']); })
      .catch(function () {})
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names.map(function (name) {
        // Limpa caches antigos, mas NUNCA apaga as faixas baixadas.
        if (name !== OFFLINE_CACHE && name !== SHELL_CACHE) return caches.delete(name);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isDownloadable(pathname) {
  return /\/(audio\/[^/]+\.mp3|capas\/[^/]+\.jpg|letras\/[^/]+\.txt)$/.test(pathname);
}

function isShell(pathname) {
  return /\/(index\.html|instalar\.html|manifest\.webmanifest|icon-(180|192|512)\.png)$/.test(pathname) ||
    pathname.endsWith('/');
}

// Serve do cache respeitando Range (o Safari pede pedaços do MP3;
// sem isso a faixa baixada pode não tocar ou não deixar avançar).
function serveFromCache(request, cached) {
  var range = request.headers.get('range');
  if (!range) return cached;
  return cached.clone().blob().then(function (blob) {
    var m = /bytes=(\d*)-(\d*)/.exec(range);
    if (!m) return cached;
    var start = m[1] === '' ? 0 : parseInt(m[1], 10);
    var end = m[2] === '' ? blob.size - 1 : Math.min(parseInt(m[2], 10), blob.size - 1);
    if (isNaN(start) || isNaN(end) || start > end || start >= blob.size) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': 'bytes */' + blob.size }
      });
    }
    var slice = blob.slice(start, end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Type': cached.headers.get('Content-Type') || blob.type || 'audio/mpeg',
        'Content-Range': 'bytes ' + start + '-' + end + '/' + blob.size,
        'Content-Length': String(slice.size),
        'Accept-Ranges': 'bytes'
      }
    });
  });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // version.txt e o próprio sw.js: rede sempre, sem cache, sem interceptar.
  if (/\/(version\.txt|sw\.js)$/.test(url.pathname)) return;

  // Faixas/capas/letras: cache-first SÓ do que foi baixado explicitamente.
  if (isDownloadable(url.pathname)) {
    event.respondWith(
      caches.open(OFFLINE_CACHE).then(function (cache) {
        return cache.match(url.pathname, { ignoreSearch: true });
      }).then(function (cached) {
        if (cached) return serveFromCache(request, cached);
        return fetch(request); // não baixou: rede, sem guardar automaticamente
      })
    );
    return;
  }

  // Esqueleto do app: network-first (versão nova sempre que houver internet),
  // cache apenas como fallback pra abrir offline.
  if (request.mode === 'navigate' || isShell(url.pathname)) {
    var key = request.mode === 'navigate' ? 'index.html' : url.pathname;
    event.respondWith(
      fetch(request).then(function (response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(SHELL_CACHE).then(function (cache) { cache.put(key, copy); });
        }
        return response;
      }).catch(function () {
        return caches.open(SHELL_CACHE).then(function (cache) {
          return cache.match(key, { ignoreSearch: true });
        }).then(function (cached) {
          if (cached) return cached;
          return new Response('Sem internet no momento. Abra o app conectado uma vez e baixe suas faixas favoritas.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        });
      })
    );
  }
  // Qualquer outra coisa: comportamento normal do navegador.
});
