// Stockage des sauvegardes chiffrées de Control BB.
// Le contenu est chiffré sur le téléphone : ce service ne voit jamais les données en clair.
const ORIGINS = ['https://jaemeson-ra.github.io', 'http://localhost:8811'];

export default {
  async fetch(req, env) {
    const o = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET,PUT,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
      'Cache-Control': 'no-store',
    };
    const out = (body, status) => new Response(body, { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const m = new URL(req.url).pathname.match(/^\/d\/([a-f0-9]{64})$/);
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
