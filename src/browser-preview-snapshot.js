import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { posix } from 'node:path';

const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.wasm', 'application/wasm'],
]);

// The supervisor supplies immutable Git blobs. Bind a fresh origin and never
// resolve a request to a filesystem path.
export async function serveSnapshot(assets) {
  if (!Array.isArray(assets) || !assets.length || assets.length > 64) {
    throw new Error('Invalid committed preview assets.');
  }
  const files = new Map();
  let total = 0;
  for (const asset of assets) {
    if (
      typeof asset.path !== 'string' ||
      asset.path.length > 300 ||
      files.has(asset.path) ||
      typeof asset.base64 !== 'string' ||
      asset.base64.length > 1_398_104
    ) {
      throw new Error('Invalid committed preview asset.');
    }
    const bytes = Buffer.from(asset.base64, 'base64');
    total += bytes.length;
    if (bytes.length > 1048576 || total > 4194304) {
      throw new Error('Committed preview exceeded its size budget.');
    }
    files.set(asset.path, bytes);
  }
  const token = randomUUID();
  let host;
  const server = createServer(
    { requestTimeout: 2000, keepAliveTimeout: 200 },
    (request, response) => {
      if (
        request.method !== 'GET' ||
        request.headers.host !== host ||
        request.headers['x-lascoria-preview'] !== token ||
        request.url.length > 1024
      ) {
        response.writeHead(403).end();
        return;
      }
      let path;
      try {
        path = new URL(request.url, 'http://127.0.0.1').pathname.slice(1);
      } catch {
        response.writeHead(400).end();
        return;
      }
      const index = path ? `${path.replace(/\/$/, '')}/index.html` : 'index.html';
      const name = files.has(path) ? path : index;
      const content = files.get(name);
      if (!content) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, {
          'Content-Type':
            types.get(posix.extname(name).toLowerCase()) ?? 'application/octet-stream',
          'Cache-Control': 'no-store',
          'Content-Security-Policy':
            "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'none'; sandbox allow-scripts allow-same-origin; form-action 'none'; object-src 'none'; base-uri 'self'",
          'X-Content-Type-Options': 'nosniff',
          'X-DNS-Prefetch-Control': 'off',
          'Referrer-Policy': 'no-referrer',
        })
        .end(content);
    },
  );
  server.maxConnections = 8;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  host = `127.0.0.1:${server.address().port}`;
  return {
    origin: `http://${host}`,
    token,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
