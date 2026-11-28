// オフラインでも開けるようにキャッシュする。
// オンライン時はブラウザのHTTPキャッシュも通さず、常に最新を取りに行く。
// あわせて、サーバーからの「合図」（中身なしのプッシュ）を受けて、端末内のデータから通知を作る。
const VERSION = '2.0';
const CACHE = 'hibi-saifu-' + VERSION;
const FILES = ['./', './index.html', './core.js', './manifest.webmanifest', './icons/icon.svg', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];

importScripts('core.js');

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-store' }).then(r => {
      const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return r;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
  );
});

/* ===== 通知 ===== */
// アプリが保存したデータ（IndexedDB）を読む
function readData() {
  return new Promise(resolve => {
    const open = indexedDB.open('hibi-saifu', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', 'readonly').objectStore('kv').get('S');
      tx.onsuccess = () => resolve(tx.result || null);
      tx.onerror = () => resolve(null);
    };
  });
}

// 朝（12時より前）か夜かで文面を変える
function buildMessage(data) {
  self.S = data;
  const t = todayKey();
  const c = compute(getPeriod(t));
  const d = c.days[c.todayIdx];
  const tm = c.days[c.todayIdx + 1];
  const morning = new Date().getHours() < 12;
  const label = dayLabel(t);
  const poolDay = c.fixed && d.off;
  const left = poolDay ? c.pool : d.allow - d.spent;
  const leftText = left < 0 ? `${yen(-left)}オーバー` : `あと${yen(Math.floor(left))}`;
  if (morning) {
    if (poolDay) return { title: `おはよう｜今日は${label}`, body: `休日に使えるお金は${leftText}（残り${c.offLeft}日）` };
    const extra = c.fixed ? `\n休日のお金 あと${yen(Math.floor(c.pool))}` : '';
    return { title: `おはよう｜今日（${label}）は${yen(Math.floor(d.allow))}`, body: `今日使えるのは${leftText}${extra}` };
  }
  let next = '';
  if (tm) next = c.fixed && tm.off
    ? (poolDay ? `明日も休日（休日は残り${c.offLeft - 1}日）` : `明日は休日。休日のお金 あと${yen(Math.floor(c.pool))}`)
    : `明日（${dayLabel(tm.key)}）は${yen(Math.floor(tm.allow))}`;
  else next = '明日から新しい期間です';
  if (poolDay) return { title: `今日のまとめ｜使った${yen(d.spent)}`, body: `休日に使えるお金 ${leftText}\n${next}` };
  return { title: `今日のまとめ｜${leftText}`, body: `使った${yen(d.spent)} / 予算${yen(Math.floor(d.allow))}\n${next}` };
}

self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let msg = { title: 'ひび財布', body: '今日の記録をつけましょう' };
    try {
      const data = await readData();
      if (data && data.plan) msg = buildMessage(data);
    } catch (err) { /* 計算に失敗しても通知は必ず出す（iOSは通知を出さないと購読が止まる） */ }
    await self.registration.showNotification(msg.title, {
      body: msg.body, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'hibi-daily',
    });
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (all.length) return all[0].focus();
    return clients.openWindow('./');
  })());
});
