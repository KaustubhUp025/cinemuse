// Local dev server for Reel Glow — lets you run the app on your laptop WITHOUT
// the Vercel CLI. It serves the static files and runs the /api/* functions with
// a tiny Vercel-compatible req/res shim. Production still uses Vercel; this file
// is only for local testing (`npm run dev`).
//
//   node dev-server.js        →  http://localhost:3000
//
// Reads keys from .env.local.

const http = require('http');
const fs = require('fs');
const path = require('path');

// ---- load .env.local into process.env ----
(function loadEnv() {
  const p = path.join(__dirname, '.env.local');
  if (!fs.existsSync(p)) { console.warn('⚠️  .env.local not found — API calls will fail.'); return; }
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i === -1) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!(k in process.env)) process.env[k] = v;
  }
})();

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// map /api/<name> and /api/video/<name> to the function file
function apiFile(pathname) {
  const rel = pathname.replace(/^\/api\//, '').split('?')[0];
  if (!rel || rel.includes('..')) return null;
  const f = path.join(ROOT, 'api', rel + '.js');
  return fs.existsSync(f) ? f : null;
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(Buffer.alloc(0)));
  });
}

function makeRes(raw) {
  return {
    statusCode: 200,
    setHeader: (k, v) => raw.setHeader(k, v),
    status(code) { this.statusCode = code; return this; },
    json(obj) { raw.writeHead(this.statusCode, { 'Content-Type': 'application/json' }); raw.end(JSON.stringify(obj)); },
    send(data) { raw.writeHead(this.statusCode); raw.end(data); },
    end(data) { raw.writeHead(this.statusCode); raw.end(data); },
  };
}

const server = http.createServer(async (raw, res) => {
  const url = new URL(raw.url, `http://${raw.headers.host}`);
  const pathname = decodeURIComponent(url.pathname);

  // ---- API routes ----
  if (pathname.startsWith('/api/')) {
    const file = apiFile(pathname);
    if (!file) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"Not found"}'); }

    const bodyBuf = await readBody(raw);
    const ct = raw.headers['content-type'] || '';
    let body;
    if (ct.includes('application/json')) {
      try { body = bodyBuf.length ? JSON.parse(bodyBuf.toString('utf8')) : {}; } catch { body = {}; }
    } else {
      body = bodyBuf; // raw Buffer (e.g. octet-stream chunk uploads)
    }

    const query = {};
    for (const [k, v] of url.searchParams.entries()) query[k] = v;

    const req = { method: raw.method, headers: raw.headers, url: raw.url, query, body };
    const wrapped = makeRes(res);
    try {
      const handler = require(file);
      await handler(req, wrapped);
    } catch (e) {
      console.error('API error', pathname, e);
      if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Server error', detail: String(e).slice(0, 300) })); }
    }
    return;
  }

  // ---- static files ----
  let rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.join(ROOT, rel);
  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404); return res.end('Not found');
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': STATIC_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store, no-cache, must-revalidate', // always serve fresh during dev
  });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, () => {
  console.log(`\n  ✨ Reel Glow running →  http://localhost:${PORT}\n`);
});
