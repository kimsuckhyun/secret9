// 로컬 실시간 모드 개발 서버 — node tools/dev-server.mjs [포트=8080] [PostgREST=http://localhost:3001]
// · 프로젝트 정적 파일 제공
// · /js/config.js 를 이 서버 주소로 바꿔서 제공 (Supabase 대신 로컬 PostgREST 사용)
// · /rest/v1/* → PostgREST 로 프록시 (Supabase 와 같은 경로 규칙)
// Supabase Realtime 은 없으므로 클라이언트는 자동으로 5초 폴링으로 동작한다.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
const ROOT = new URL('..', import.meta.url).pathname;
const PORT = +(process.argv[2] || 8080);
const API = process.argv[3] || 'http://localhost:3001';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/rest/v1/')) {
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' }); return res.end(); }
      const chunks = []; for await (const c of req) chunks.push(c);
      const r = await fetch(API + url.pathname.slice('/rest/v1'.length), { method: req.method, headers: { 'content-type': 'application/json' }, body: req.method === 'GET' ? undefined : Buffer.concat(chunks) });
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (url.pathname === '/js/config.js') {
      res.writeHead(200, { 'content-type': TYPES['.js'], 'cache-control': 'no-store' });
      return res.end(`window.S9_CONFIG = { SUPABASE_URL: 'http://${req.headers.host}', SUPABASE_ANON_KEY: 'local-dev-anon-key', PUBLIC_URL: '', POLL_MS: 5000 };`);
    }
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    if (p.endsWith('/')) p += 'index.html';
    const file = join(ROOT, p);
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch (e) { res.writeHead(e.code === 'ENOENT' ? 404 : 502, { 'content-type': 'text/plain' }); res.end(String(e.message || e)); }
}).listen(PORT, () => console.log(`SECRET 9 dev server → http://localhost:${PORT}  (API ${API})`));
