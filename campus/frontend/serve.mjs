#!/usr/bin/env node
/**
 * Tiny local static server for the Muse Creative Campus 3D studio frontend.
 *
 *   node campus/frontend/serve.mjs [port]
 *
 * Serves:
 *   /            -> campus/frontend/
 *   /vendor/*    -> <project>/public/vendor/*
 *   /assets/*    -> <project>/public/assets/*
 *
 * Defaults to 127.0.0.1:47960. No dependencies, no network access.
 */
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = __dirname;
const PUBLIC_ROOT = path.resolve(__dirname, '../../public');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || process.argv[2] || 47960);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2',
};

function safeResolve(root, relativePath) {
  const target = path.resolve(root, '.' + path.sep + relativePath);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (target !== root && !target.startsWith(rootWithSep)) return null;
  return target;
}

const server = http.createServer((req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || HOST}`);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }
    if (pathname.includes('\0')) {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    let root = FRONTEND_ROOT;
    let rel = pathname;
    if (pathname.startsWith('/office/')) {
      rel = 'org-preview.html';
    } else if (pathname.startsWith('/preview/')) {
      root = PUBLIC_ROOT;
      rel = pathname.slice('/preview/'.length);
    } else if (pathname.startsWith('/vendor/')) {
      root = path.join(PUBLIC_ROOT, 'vendor');
      rel = pathname.slice('/vendor/'.length);
    } else if (pathname.startsWith('/assets/')) {
      root = path.join(PUBLIC_ROOT, 'assets');
      rel = pathname.slice('/assets/'.length);
    }

    let filePath = safeResolve(root, rel);
    if (!filePath) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    if (existsSync(filePath) && statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Not found: ${pathname}`);
      return;
    }

    const stat = statSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(filePath).pipe(res);
  } catch (err) {
    console.error('[muse-studio] request failed:', err);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Internal Server Error');
  }
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`[muse-studio] port ${PORT} is already in use.`);
  } else {
    console.error('[muse-studio] server error:', err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[muse-studio] Muse 工作室 · 样板间`);
  console.log(`[muse-studio] http://${HOST}:${PORT}`);
  console.log(`[muse-studio] frontend: ${FRONTEND_ROOT}`);
  console.log(`[muse-studio] public:   ${PUBLIC_ROOT}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 800).unref();
  });
}
