// 트렌드레이더 서비스 워커 (G1): 마지막으로 받은 대시보드·주간 리포트를 저장해 두고 인터넷이 없으면 그걸 보여 준다.
// - 화면(HTML)은 항상 인터넷 먼저(no-cache 로 새 버전 확인). 받으면 저장 → 새 데이터는 다음에 열 때 바로 보임.
//   인터넷이 끊기면 저장한 화면을, 6초 안에 안 오면(느린 연결) 저장한 화면을 먼저 보여 주고 뒤에서 받은 새 화면을 저장.
//   저장한 화면을 보여 줄 때는 <html data-offline="offline|slow"> 를 붙여 페이지가 맨 위에 "오프라인 – 마지막 갱신"을 띄운다.
// - 대시보드를 받을 때 그 안의 주간 리포트·점검 링크(weekly/*.html, check.html)도 뒤에서 받아 둔다 (1시간에 한 번까지).
// - 아이콘·manifest 는 저장본 먼저, 뒤에서 새로 받아 갱신. version.json·sw.js·다른 사이트(유튜브 썸네일)는 건드리지 않는다.
// - 이 파일을 고치면 VER 를 올린다 (예전 저장본을 지움).
const VER = 'trendradar-v3';
const TIMEOUT_MS = 6000;
const WEEKLY_EVERY_MS = 60 * 60 * 1000;
const SCOPE = new URL(self.registration.scope);
const SHELL = ['./', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

// 저장 이름: 주소의 ?·# 를 빼고, /로 끝나면 index.html 을 붙임 (./ 와 index.html 을 같은 것으로)
function key(u) {
  const url = new URL(u, SCOPE);
  url.search = '';
  url.hash = '';
  if (url.pathname.endsWith('/')) url.pathname += 'index.html';
  return url.href;
}

function stamp(body, res) {
  return new Response(body, {
    status: 200,
    headers: {'Content-Type': res.headers.get('Content-Type') || 'text/html; charset=utf-8', 'X-Saved-At': String(Date.now())},
  });
}

async function fetchPage(url) {
  const res = await fetch(url, {cache: 'no-cache', credentials: 'same-origin'});
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const html = await res.text();
  return {html, res: stamp(html, res)};
}

async function saveWeekly(cache, html) {
  const links = [...new Set([...html.matchAll(/href="(weekly\/[\w-]+\.html|check\.html)"/g)].map(m => m[1]))];
  for (const u of links) {
    const k = key(u);
    const old = await cache.match(k);
    if (old && Date.now() - Number(old.headers.get('X-Saved-At') || 0) < WEEKLY_EVERY_MS) continue;
    try {
      const got = await fetchPage(k);
      await cache.put(k, got.res);
    } catch (_) { /* 다음에 다시 */ }
  }
}

async function markSaved(res, why) {
  const html = (await res.text()).replace(/<html\b/i, '<html data-offline="' + why + '"');
  return new Response(html, {headers: {'Content-Type': 'text/html; charset=utf-8'}});
}

function noCopy() {
  const html = '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">' +
    '<title>트렌드레이더 · 오프라인</title></head>' +
    '<body style="margin:0;background:#0f0f0f;color:#f1f1f1;font-family:-apple-system,sans-serif;padding:40px 20px;text-align:center">' +
    '<h2>📴 오프라인</h2><p>이 화면은 아직 저장되지 않았습니다.<br>인터넷에 연결된 상태에서 한 번 열면 다음부터는 오프라인에서도 보입니다.</p>' +
    '<p><a style="color:#3ea6ff" href="' + SCOPE.href + '">대시보드로</a></p></body></html>';
  return new Response(html, {status: 503, headers: {'Content-Type': 'text/html; charset=utf-8'}});
}

async function page(event) {
  const cache = await caches.open(VER);
  const k = key(event.request.url);
  const net = fetchPage(event.request.url);
  // 받은 새 화면은 (늦게 와도) 저장하고, 대시보드면 주간 리포트도 받아 둔다
  event.waitUntil(net.then(async got => {
    await cache.put(k, got.res.clone());
    if (k === key('./')) await saveWeekly(cache, got.html);
  }).catch(() => {}));
  const saved = await cache.match(k);
  if (!saved) {
    try { return (await net).res.clone(); } catch (_) { return noCopy(); }
  }
  const slow = new Promise(resolve => setTimeout(() => resolve(null), TIMEOUT_MS));
  try {
    const got = await Promise.race([net, slow]);
    if (got) return got.res.clone();
    return markSaved(saved, 'slow');
  } catch (_) {
    return markSaved(saved, 'offline');
  }
}

async function asset(event) {
  const cache = await caches.open(VER);
  const k = key(event.request.url);
  const saved = await cache.match(k);
  const net = fetch(event.request.url, {cache: 'no-cache'}).then(async res => {
    if (res.ok) await cache.put(k, res.clone());
    return res;
  });
  if (saved) {
    event.waitUntil(net.catch(() => {}));
    return saved;
  }
  return net;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(VER);
    await Promise.all(SHELL.map(async u => {
      try {
        const res = await fetch(new URL(u, SCOPE), {cache: 'no-cache'});
        if (!res.ok) return;
        if (u === './') {
          const html = await res.text();
          await cache.put(key(u), stamp(html, res));
          await saveWeekly(cache, html);
        } else {
          await cache.put(key(u), res);
        }
      } catch (_) { /* 처음 설치 때 못 받은 것은 열 때 저장 */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name !== VER) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;
  const name = url.pathname.slice(SCOPE.pathname.length);
  if (name === 'sw.js' || name === 'version.json' || name === 'robots.txt') return;
  const isPage = req.mode === 'navigate' || name === '' || name.endsWith('.html');
  event.respondWith(isPage ? page(event) : asset(event));
});
