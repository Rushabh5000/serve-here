#!/usr/bin/env node
'use strict';

const http = require('http');
const fs   = require('fs');
const path = require('path');
const os   = require('os');

const VERSION = '1.0.1';

// ─── ANSI ─────────────────────────────────────────────────────────────────────
const isTTY  = process.stdout.isTTY;
const c      = (code, t) => isTTY ? `\x1b[${code}m${t}\x1b[0m` : t;
const bold   = t => c('1',  t);
const dim    = t => c('2',  t);
const red    = t => c('31', t);
const green  = t => c('32', t);
const yellow = t => c('33', t);
const cyan   = t => c('36', t);

// ─── MIME types ───────────────────────────────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',  '.js':  'text/javascript; charset=utf-8',
  '.mjs':  'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.map':  'application/json', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.xml':  'application/xml',  '.svg': 'image/svg+xml',
  '.png':  'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.eot': 'application/vnd.ms-fontobject',
  '.mp4':  'video/mp4', '.webm': 'video/webm', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.pdf':  'application/pdf', '.zip': 'application/zip', '.gz': 'application/gzip',
  '.wasm': 'application/wasm', '.csv': 'text/csv; charset=utf-8',
};
function mimeFor(p) { return MIME[path.extname(p).toLowerCase()] || 'application/octet-stream'; }

// Text-ish types are safe to serve without forcing download
const isText = m => /^text\/|json|javascript|xml|svg/.test(m);

// ─── HTML helpers ─────────────────────────────────────────────────────────────
function esc(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[ch]));
}

function fmtSize(b) {
  if (b < 1024) return `${b} B`;
  if (b < 1024**2) return `${(b/1024).toFixed(1)} KB`;
  if (b < 1024**3) return `${(b/1024**2).toFixed(1)} MB`;
  return `${(b/1024**3).toFixed(2)} GB`;
}

function dirListingHtml(urlPath, entries) {
  const rows = [];
  if (urlPath !== '/') {
    rows.push(`<tr><td><a href="../">📁 ../</a></td><td></td><td></td></tr>`);
  }
  // dirs first, then files, alpha
  entries.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
  for (const e of entries) {
    const icon = e.isDir ? '📁' : '📄';
    const href = encodeURIComponent(e.name) + (e.isDir ? '/' : '');
    const size = e.isDir ? '' : fmtSize(e.size);
    const mtime = e.mtime ? e.mtime.toISOString().slice(0, 16).replace('T', ' ') : '';
    rows.push(`<tr><td><a href="${href}">${icon} ${esc(e.name)}${e.isDir ? '/' : ''}</a></td><td class="s">${size}</td><td class="m">${mtime}</td></tr>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Index of ${esc(urlPath)}</title>
<style>
  body{font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;color:#222}
  h1{font-size:1.1rem;font-weight:600;border-bottom:1px solid #eee;padding-bottom:.5rem}
  table{width:100%;border-collapse:collapse}
  td{padding:.25rem .5rem;border-bottom:1px solid #f3f3f3}
  td.s,td.m{color:#999;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
  a{color:#06c;text-decoration:none}a:hover{text-decoration:underline}
  @media(prefers-color-scheme:dark){body{background:#1a1a1a;color:#ddd}h1{border-color:#333}td{border-color:#2a2a2a}a{color:#6af}td.s,td.m{color:#777}}
</style></head><body>
<h1>Index of ${esc(urlPath)}</h1>
<table>${rows.join('')}</table>
<p style="color:#aaa;margin-top:2rem">${esc('serve-here v' + VERSION)}</p>
</body></html>`;
}

// ─── Path safety ──────────────────────────────────────────────────────────────
function resolveSafe(rootDir, realRoot, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath.split('?')[0]); } catch { return null; }
  // Null-byte guard — prevents crashes and C-string truncation tricks
  if (decoded.includes('\0')) return null;
  const full = path.join(rootDir, decoded);
  const rel  = path.relative(rootDir, full);
  // Lexical containment check
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (full !== rootDir && !full.startsWith(rootDir + path.sep)) return null;
  // Symlink escape check — resolve the real path and re-verify containment
  try {
    const realFull = fs.realpathSync(full);
    if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) return null;
  } catch { /* path doesn't exist — lexical check is sufficient; stat returns 404 */ }
  return full;
}

// ─── Local IPs for the banner ─────────────────────────────────────────────────
function localIPs() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name]) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

// ─── CLI ──────────────────────────────────────────────────────────────────────
const args        = process.argv.slice(2);
const VALUE_FLAGS  = new Set(['-p', '--port', '--host']);

function getFlag(...names) { for (const f of names) { const i = args.indexOf(f); if (i !== -1) return args[i + 1]; } return null; }
function hasFlag(...names) { return names.some(f => args.includes(f)); }

const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('-')) { if (VALUE_FLAGS.has(args[i])) i++; }
  else positional.push(args[i]);
}

if (hasFlag('--version', '-v')) { console.log(`serve-here v${VERSION}`); process.exit(0); }

if (hasFlag('--help', '-h')) {
  console.log(`
${bold('serve-here')} — Zero-dependency static file server for the current directory

${bold('USAGE')}
  serve-here [dir] [options]

${bold('OPTIONS')}
  -p, --port <n>   Port (default: 8080, auto-increments if busy)
  --host <addr>    Bind address (default: 0.0.0.0 = all interfaces)
  --spa            Single-page-app mode: serve index.html for unknown routes
  --no-listing     Disable directory listings (404 instead)
  --no-cache       Send no-cache headers (good for active development)
  --cors           Add permissive CORS headers
  --quiet          Don't log each request
  --version        Show version

${bold('FEATURES')}
  Correct MIME types · directory listings · HTTP range requests
  (video/audio seeking) · path-traversal protection · LAN-accessible

${bold('EXAMPLES')}
  serve-here                    # Serve ./ on http://localhost:8080
  serve-here dist -p 3000       # Serve ./dist on port 3000
  serve-here --spa              # SPA fallback to index.html
  serve-here --no-cache --cors  # Dev mode
`);
  process.exit(0);
}

const rootDir   = path.resolve(positional[0] || '.');
let   port      = parseInt(getFlag('-p', '--port') || '8080', 10);
const host      = getFlag('--host') || '0.0.0.0';
const spaMode   = hasFlag('--spa');
const noListing = hasFlag('--no-listing');
const noCache   = hasFlag('--no-cache');
const cors      = hasFlag('--cors');
const quiet     = hasFlag('--quiet');

if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
  console.error(red(`\nNot a directory: ${rootDir}\n`)); process.exit(1);
}
// Resolve root symlinks once at startup for the symlink-escape check
let realRoot;
try { realRoot = fs.realpathSync(rootDir); } catch { realRoot = rootDir; }

// ─── Request handler ──────────────────────────────────────────────────────────
function logReq(status, method, url, ms) {
  if (quiet) return;
  const sc = status < 300 ? green(status) : status < 400 ? cyan(status) : status < 500 ? yellow(status) : red(status);
  console.log(`  ${dim(new Date().toLocaleTimeString())}  ${sc}  ${method.padEnd(4)} ${url}  ${dim(ms + 'ms')}`);
}

function send(res, status, headers, body) {
  if (cors) {
    headers['Access-Control-Allow-Origin'] = '*';
    headers['Access-Control-Allow-Methods'] = 'GET, HEAD, OPTIONS';
  }
  res.writeHead(status, headers);
  if (body) res.end(body); else res.end();
}

const server = http.createServer((req, res) => {
  const start = Date.now();
  const done  = status => logReq(status, req.method, req.url, Date.now() - start);

  if (req.method === 'OPTIONS') { send(res, 204, {}); return done(204); }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, { 'Content-Type': 'text/plain' }, 'Method Not Allowed'); return done(405);
  }

  let target = resolveSafe(rootDir, realRoot, req.url);
  if (target === null) { send(res, 403, { 'Content-Type': 'text/plain' }, 'Forbidden'); return done(403); }

  fs.stat(target, (err, st) => {
    if (err) return serveMissing();

    if (st.isDirectory()) {
      // Try index.html
      const indexPath = path.join(target, 'index.html');
      if (fs.existsSync(indexPath)) { target = indexPath; return serveFile(indexPath); }
      if (noListing) return serveMissing();
      // Directory listing
      const urlPath = req.url.split('?')[0];
      if (!urlPath.endsWith('/')) { send(res, 301, { Location: urlPath + '/' }); return done(301); }
      fs.readdir(target, { withFileTypes: true }, (e, dirents) => {
        if (e) { send(res, 500, { 'Content-Type': 'text/plain' }, 'Error'); return done(500); }
        const entries = dirents.map(d => {
          let size = 0, mtime = null;
          try { const s = fs.statSync(path.join(target, d.name)); size = s.size; mtime = s.mtime; } catch {}
          return { name: d.name, isDir: d.isDirectory(), size, mtime };
        });
        const html = dirListingHtml(urlPath, entries);
        send(res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) }, req.method === 'HEAD' ? null : html);
        done(200);
      });
      return;
    }

    return serveFile(target);
  });

  function serveFile(filePath) {
    // Symlink-escape guard: re-verify real path for every serveFile() call
    // (index.html and SPA-fallback paths bypass resolveSafe(), so we re-check here)
    try {
      const realFull = fs.realpathSync(filePath);
      if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) {
        send(res, 403, { 'Content-Type': 'text/plain' }, 'Forbidden');
        return done(403);
      }
    } catch { /* file doesn't exist yet — fs.stat below will return the error */ }

    fs.stat(filePath, (err, st) => {
      if (err) return serveMissing();
      const mime = mimeFor(filePath);
      const headers = {
        'Content-Type': mime,
        'Last-Modified': st.mtime.toUTCString(),
        'Accept-Ranges': 'bytes',
      };
      if (noCache) headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
      else headers['Cache-Control'] = 'public, max-age=3600';
      if (!isText(mime) && /octet-stream|zip|gzip|pdf/.test(mime)) {
        headers['Content-Disposition'] = `inline; filename="${path.basename(filePath)}"`;
      }

      // Range request support (video/audio seeking, resumable downloads)
      const range = req.headers.range;
      if (range) {
        const m = range.match(/bytes=(\d*)-(\d*)/);
        if (m) {
          let s = m[1] === '' ? null : parseInt(m[1], 10);
          let e = m[2] === '' ? null : parseInt(m[2], 10);
          if (s === null) { s = st.size - e; e = st.size - 1; }
          else if (e === null) { e = st.size - 1; }
          if (s > e || s < 0 || e >= st.size) {
            send(res, 416, { 'Content-Range': `bytes */${st.size}` }); return done(416);
          }
          headers['Content-Range'] = `bytes ${s}-${e}/${st.size}`;
          headers['Content-Length'] = e - s + 1;
          res.writeHead(206, headers);
          if (req.method === 'HEAD') { res.end(); return done(206); }
          fs.createReadStream(filePath, { start: s, end: e }).pipe(res);
          return done(206);
        }
      }

      headers['Content-Length'] = st.size;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') { res.end(); return done(200); }
      fs.createReadStream(filePath).pipe(res);
      done(200);
    });
  }

  function serveMissing() {
    if (spaMode) {
      const indexPath = path.join(rootDir, 'index.html');
      if (fs.existsSync(indexPath)) return serveFile(indexPath);
    }
    const body = `404 Not Found: ${esc(req.url)}`;
    send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, req.method === 'HEAD' ? null : body);
    done(404);
  }
});

// ─── Start (with port auto-increment) ─────────────────────────────────────────
let attempts = 0;
function start() {
  server.listen(port, host, () => {
    const ips = localIPs();
    console.log(`\n${bold('serve-here')}  ${dim('serving')} ${cyan(rootDir)}\n`);
    console.log(`  ${bold('Local')}    http://localhost:${port}`);
    for (const ip of ips) console.log(`  ${bold('Network')}  http://${ip}:${port}`);
    const flags = [spaMode && 'SPA', noCache && 'no-cache', cors && 'CORS', noListing && 'no-listing'].filter(Boolean);
    console.log(dim(`\n  ${flags.length ? flags.join(' · ') + ' · ' : ''}Ctrl+C to stop\n`));
  });
}

server.on('error', err => {
  if (err.code === 'EADDRINUSE' && attempts < 10) {
    attempts++; port++; start();
  } else {
    console.error(red(`\nServer error: ${err.message}\n`)); process.exit(1);
  }
});

process.on('SIGINT', () => { console.log(dim('\n  Stopped.\n')); process.exit(0); });

start();
