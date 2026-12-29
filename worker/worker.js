// Stockage des sauvegardes chiffrées de Control BB + rappels par notification.
// Le contenu est chiffré sur le téléphone : ce service ne voit jamais les données en clair.
// Pour les rappels, il ne garde que l'adresse de notification, l'heure choisie et le fuseau.
const ORIGINS = ['https://jaemeson-ra.github.io', 'http://localhost:8811'];
const VAPID_PUB = 'BJaAxTt3nvZeTmzPHqfuOsWP4-gUY4DWsntcKTonvEmBi6ri232eKSuPi3b_CqGeU0OOsSLmM9wuoVgZcVI_a30';
const VAPID_SUB = 'https://jaemeson-ra.github.io/control-bb/';
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|notify\.windows\.com)$|^fcm\.googleapis\.com$|^updates\.push\.services\.mozilla\.com$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (s) => new TextEncoder().encode(s);
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const subKey = async (endpoint) => 'p:' + hex(await crypto.subtle.digest('SHA-256', enc(endpoint)));

function okEndpoint(e) {
  if (typeof e !== 'string' || e.length > 700) return false;
  try { const u = new URL(e); return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname); } catch (x) { return false; }
}

// Notification sans contenu : seul un jeton signé (VAPID) est envoyé au service de notification.
async function sendPush(env, endpoint) {
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: VAPID_SUB })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc(head + '.' + body));
  return fetch(endpoint, { method: 'POST', headers: { Authorization: `vapid t=${head}.${body}.${b64u(sig)}, k=${VAPID_PUB}`, TTL: '3600', Urgency: 'high' } });
}

// Heure et date locales d'un fuseau
function local(tz, at) {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(at))) p[x.type] = x.value;
  return { min: Number(p.hour) * 60 + Number(p.minute), date: `${p.year}-${p.month}-${p.day}` };
}

// Toutes les 5 minutes : un rappel à l'heure choisie, un second une heure après si la prise n'est pas confirmée.
async function remind(env) {
  let cursor;
  do {
    const l = await env.KV.list({ prefix: 'p:', cursor });
    for (const k of l.keys) {
      const m = k.metadata;
      if (!m || !m.e || !TIME.test(m.t)) continue;
      try {
        const now = local(m.tz, Date.now());
        let delta = now.min - (Number(m.t.slice(0, 2)) * 60 + Number(m.t.slice(3))), date = now.date;
        if (delta < 0) { delta += 1440; date = local(m.tz, Date.now() - 864e5).date; }
        if (delta >= 180 || m.done === date) continue;
        const n = m.sent === date ? (m.n || 0) : 0;
        if (n >= 2 || (n === 1 && delta < 60)) continue;
        const r = await sendPush(env, m.e);
        if (r.status === 404 || r.status === 410) await env.KV.delete(k.name);
        else if (r.ok) await env.KV.put(k.name, '1', { metadata: { ...m, sent: date, n: n + 1 } });
        else console.log('push', r.status);
      } catch (x) { console.log('push error', String(x)); }
    }
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
}

export default {
  async scheduled(ev, env, ctx) { ctx.waitUntil(remind(env)); },

  async fetch(req, env) {
    const o = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET,PUT,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
      'Cache-Control': 'no-store',
    };
    const out = (body, status) => new Response(body, { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const path = new URL(req.url).pathname;

    const pm = path.match(/^\/push\/(sub|done|unsub|test)$/);
    if (pm) {
      if (req.method !== 'POST') return out('{"error":"method"}', 405);
      if (!ORIGINS.includes(o)) return out('{"error":"origin"}', 403);
      let j;
      try { j = JSON.parse((await req.text()).slice(0, 2000)); } catch (e) { return out('{"error":"json"}', 400); }
      if (!j || !okEndpoint(j.endpoint)) return out('{"error":"endpoint"}', 400);
      const key = await subKey(j.endpoint);
      const done = DATE.test(j.done || j.date || '') ? (j.done || j.date) : '';
      if (pm[1] === 'sub') {
        if (!TIME.test(j.time || '')) return out('{"error":"time"}', 400);
        let tz = 'UTC';
        try { local(String(j.tz), Date.now()); tz = String(j.tz).slice(0, 64); } catch (e) {}
        const old = (await env.KV.getWithMetadata(key)).metadata;
        const keep = old && old.t === j.time ? { sent: old.sent || '', n: old.n || 0 } : { sent: '', n: 0 };
        await env.KV.put(key, '1', { metadata: { e: j.endpoint, t: j.time, tz, done, ...keep } });
        return out('{"ok":true}', 200);
      }
      const cur = (await env.KV.getWithMetadata(key)).metadata;
      if (!cur) return out('{"error":"unknown"}', 404);
      if (pm[1] === 'unsub') { await env.KV.delete(key); return out('{"ok":true}', 200); }
      if (pm[1] === 'done') { await env.KV.put(key, '1', { metadata: { ...cur, done } }); return out('{"ok":true}', 200); }
      const r = await sendPush(env, cur.e);
      if (r.status === 404 || r.status === 410) await env.KV.delete(key);
      return out(JSON.stringify({ ok: r.ok, status: r.status }), r.ok ? 200 : 502);
    }

    const m = path.match(/^\/d\/([a-f0-9]{64})$/);
    if (!m) return out('{"error":"not_found"}', 404);
    if (req.method === 'GET') {
      const v = await env.KV.get(m[1]);
      return v ? out(v, 200) : out('{"error":"empty"}', 404);
    }
    if (req.method === 'PUT') {
      if (!ORIGINS.includes(o)) return out('{"error":"origin"}', 403);
      const body = await req.text();
      if (body.length > 400000) return out('{"error":"too_big"}', 413);
      let j;
      try { j = JSON.parse(body); } catch (e) { return out('{"error":"json"}', 400); }
      if (!j || typeof j.rev !== 'number' || typeof j.iv !== 'string' || typeof j.ct !== 'string') return out('{"error":"shape"}', 400);
      await env.KV.put(m[1], JSON.stringify({ rev: j.rev, iv: j.iv, ct: j.ct }));
      return out('{"ok":true}', 200);
    }
    return out('{"error":"method"}', 405);
  },
};
