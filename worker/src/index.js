// ひび財布の通知サーバー（Cloudflare Worker）
// 役目は「決まった時刻に、中身のないプッシュ（合図）を送る」ことだけ。
// 金額などのデータは受け取らない。通知の文面は iPhone 側のアプリが端末内のデータから作る。
//
// 保存するもの（KV: SUBS）: プッシュの宛先（購読情報）と、朝・夜の通知時刻（日本時間）。
// ウィジェットをオンにした人だけ、ウィジェット用の数字（日ごとの目標と支出の合計・レベル）を
// 合言葉（ランダムな文字列）ごとに保存する。何に使ったか（メモ・カテゴリー）は受け取らない。

const ALLOWED_ORIGINS = ['https://rikimarurikimaru.github.io', 'http://localhost:8765'];
const SUBJECT = 'https://rikimarurikimaru.github.io/hibi-saifu/';

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const path = new URL(req.url).pathname;
    // ウィジェット（Scriptable）が数字を読みに来る
    if (req.method === 'GET' && path.startsWith('/widget/')) {
      const k = path.slice(8);
      const raw = validKey(k) ? await env.SUBS.get('w:' + k) : null;
      return new Response(raw || '{}', { status: raw ? 200 : 404, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
    }
    if (req.method !== 'POST') return new Response('hibi-saifu push server', { headers: cors });

    let body;
    try { body = await req.json(); } catch { return new Response('bad json', { status: 400, headers: cors }); }

    if (path === '/subscribe') {
      const sub = body.sub;
      if (!sub || typeof sub.endpoint !== 'string' || !sub.endpoint.startsWith('https://')) return new Response('bad sub', { status: 400, headers: cors });
      const rec = { endpoint: sub.endpoint, morning: validTime(body.morning), evening: validTime(body.evening) };
      await env.SUBS.put(await keyOf(sub.endpoint), JSON.stringify(rec));
      console.log(JSON.stringify({ subscribe: true, host: new URL(sub.endpoint).host, morning: rec.morning, evening: rec.evening }));
      return new Response('ok', { headers: cors });
    }
    if (path === '/unsubscribe') {
      if (typeof body.endpoint === 'string') await env.SUBS.delete(await keyOf(body.endpoint));
      console.log(JSON.stringify({ unsubscribe: true }));
      return new Response('ok', { headers: cors });
    }
    if (path === '/test') {
      const raw = typeof body.endpoint === 'string' ? await env.SUBS.get(await keyOf(body.endpoint)) : null;
      if (!raw) return new Response('not subscribed', { status: 404, headers: cors });
      const status = await sendPush(JSON.parse(raw).endpoint, env);
      console.log(JSON.stringify({ test: true, status }));
      return new Response('sent ' + status, { status: status < 300 ? 200 : 502, headers: cors });
    }
    if (path === '/widget') {
      if (!validKey(body.key)) return new Response('bad key', { status: 400, headers: cors });
      if (body.off) { await env.SUBS.delete('w:' + body.key); return new Response('ok', { headers: cors }); }
      const data = JSON.stringify(body.data || {});
      if (data.length > 4000) return new Response('too large', { status: 413, headers: cors });
      await env.SUBS.put('w:' + body.key, data, { expirationTtl: 90 * 86400 });   // 90日使わなければ消える
      return new Response('ok', { headers: cors });
    }
    return new Response('not found', { status: 404, headers: cors });
  },

  // 15分ごとに起動して、今の時刻（日本時間）に通知したい人へ合図を送る
  async scheduled(event, env, ctx) {
    const jst = new Date(event.scheduledTime + 9 * 3600 * 1000);
    const slot = `${pad(jst.getUTCHours())}:${pad(Math.floor(jst.getUTCMinutes() / 15) * 15)}`;
    let cursor;
    do {
      const list = await env.SUBS.list({ cursor });
      for (const k of list.keys) {
        if (k.name.startsWith('w:')) continue;   // ウィジェット用の数字は飛ばす
        const raw = await env.SUBS.get(k.name);
        if (!raw) continue;
        const rec = JSON.parse(raw);
        if (rec.morning !== slot && rec.evening !== slot) continue;
        const status = await sendPush(rec.endpoint, env);
        console.log(JSON.stringify({ slot, host: new URL(rec.endpoint).host, status }));
        if (status === 404 || status === 410) await env.SUBS.delete(k.name);   // 購読が無効になっていたら消す
      }
      cursor = list.list_complete ? undefined : list.cursor;
    } while (cursor);
  },
};

const validKey = k => typeof k === 'string' && /^[A-Za-z0-9_-]{24,64}$/.test(k);
const pad = n => String(n).padStart(2, '0');
const validTime = t => (typeof t === 'string' && /^([01]\d|2[0-3]):(00|15|30|45)$/.test(t)) ? t : null;
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function keyOf(endpoint) {
  return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)));
}

// VAPID（RFC 8292）の署名つきで、中身なしのプッシュを送る
async function sendPush(endpoint, env) {
  const aud = new URL(endpoint).origin;
  const header = b64url(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(new TextEncoder().encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT })));
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${header}.${claims}`));
  const jwt = `${header}.${claims}.${b64url(sig)}`;
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { TTL: '3600', Urgency: 'high', Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`, 'Content-Length': '0' },
  });
  return r.status;
}
