import { readFileSync, statSync } from 'node:fs';
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';

export const FRONTEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PLAYWRIGHT_DIST_DIR = path.join(FRONTEND_ROOT, 'node_modules', '.playwright-dist');

const API_PROXY_PATTERNS = [
  /^\/weibo\/login\/(?:status|qr|qr\/image)(?:\?.*)?$/,
  /^\/weibo\/release\/(?:current|latest)(?:\?.*)?$/,
  /^\/post\/(?:bloggers|calendar|list|like|comments|commentReplies|commentLike|image|video|videoCover|range)(?:\?.*)?$/,
  /^\/chat\/(?:groups(?:\/autoCapture)?|attitudes|since|analyses(?:\/(?:stream|\d+))?|qa(?:\/(?:agents(?:\/(?:models|[^/?]+(?:\/models)?))?|sessions(?:\/[^/?]+)?|stream|stop))?|messages(?:\/(?:brief|cursor|weiboText|send|sendImage|sendVideo))?|media|image)(?:\?.*)?$/,
];

const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

const staticCache = new Map<string, { body: Buffer; contentType: string }>();

export interface TestViteOptions {
  apiProxyTarget?: string;
  root?: string;
  hmr?: boolean;
  devServer?: boolean;
  entries?: string[];
}

export interface TestViteHandle {
  server?: ViteDevServer;
  baseUrl: string;
  close: () => Promise<void>;
}

function readCachedAsset(filePath: string) {
  const cached = staticCache.get(filePath);
  if (cached) return cached;
  try {
    if (!statSync(filePath).isFile()) return null;
    const body = readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const entry = { body, contentType: MIME_TYPES[ext] ?? 'application/octet-stream' };
    staticCache.set(filePath, entry);
    return entry;
  } catch {
    return null;
  }
}

function resolveStaticFile(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded.replace(/^\/+/, '');
  if (!relative || relative.includes('\0')) return null;

  const baseDir = relative.startsWith('tests/fixtures/') ? FRONTEND_ROOT : PLAYWRIGHT_DIST_DIR;
  const resolved = path.resolve(baseDir, relative);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  filePath: string,
) {
  const asset = readCachedAsset(filePath);
  if (!asset) {
    res.writeHead(404);
    res.end();
    return;
  }
  const headers: Record<string, string | number> = {
    'Content-Type': asset.contentType,
    'Accept-Ranges': 'bytes',
  };
  if (pathname.startsWith('/assets/')) {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable';
  }
  const rangeHeader = req.headers.range;
  if (rangeHeader?.startsWith('bytes=')) {
    const [rawStart, rawEnd] = rangeHeader.slice(6).split('-');
    const total = asset.body.length;
    const start = rawStart ? Number(rawStart) : Math.max(0, total - Number(rawEnd));
    const end = rawEnd && rawStart ? Math.min(total - 1, Number(rawEnd)) : total - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start < 0 || end >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    const slice = asset.body.subarray(start, end + 1);
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': slice.length,
    });
    res.end(req.method === 'HEAD' ? undefined : slice);
    return;
  }
  headers['Content-Length'] = asset.body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : asset.body);
}

function proxyRequest(req: IncomingMessage, res: ServerResponse, targetOrigin: string) {
  const targetUrl = new URL(req.url ?? '/', targetOrigin);
  const upstream = httpRequest(
    targetUrl,
    {
      method: req.method,
      headers: { ...req.headers, host: targetUrl.host },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    if (!res.writableEnded) res.end();
  });
  res.on('close', () => {
    if (!res.writableEnded && !upstream.destroyed) upstream.destroy();
  });
  req.pipe(upstream);
}

async function startStaticTestServer(apiProxyTarget?: string): Promise<TestViteHandle> {
  const targetOrigin = apiProxyTarget || 'http://127.0.0.1:18080';
  const server = createHttpServer((req, res) => {
    const rawUrl = req.url ?? '/';
    if (API_PROXY_PATTERNS.some((pattern) => pattern.test(rawUrl))) {
      proxyRequest(req, res, targetOrigin);
      return;
    }
    const pathname = new URL(rawUrl, 'http://127.0.0.1').pathname;
    const filePath = resolveStaticFile(pathname);
    if (!filePath) {
      res.writeHead(404);
      res.end();
      return;
    }
    serveStatic(req, res, pathname, filePath);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Missing static test server address');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function startTestVite(options: TestViteOptions = {}): Promise<TestViteHandle> {
  const { apiProxyTarget, root = FRONTEND_ROOT, hmr = false, devServer = false } = options;
  if (!hmr && !devServer) {
    return startStaticTestServer(apiProxyTarget);
  }

  const workerId = process.env.TEST_PARALLEL_INDEX ?? '0';
  const cacheDir = path.join(
    FRONTEND_ROOT,
    'node_modules',
    hmr ? `.vite-pw-hmr-w${workerId}` : `.vite-pw-dev-w${workerId}`,
  );
  const entries =
    options.entries ?? (hmr ? ['post/index.html'] : ['chat/index.html', 'post/index.html']);

  const previousTarget = process.env.API_PROXY_TARGET;
  if (apiProxyTarget !== undefined) {
    process.env.API_PROXY_TARGET = apiProxyTarget;
  }

  let server: ViteDevServer;
  try {
    server = await createServer({
      configFile: path.join(FRONTEND_ROOT, 'vite.config.ts'),
      root,
      cacheDir,
      logLevel: 'error',
      optimizeDeps: { entries },
      server: {
        host: '127.0.0.1',
        port: 0,
        ...(hmr ? {} : { hmr: false, watch: null }),
      },
    });
    await server.listen();
  } finally {
    if (apiProxyTarget !== undefined) {
      if (previousTarget === undefined) {
        delete process.env.API_PROXY_TARGET;
      } else {
        process.env.API_PROXY_TARGET = previousTarget;
      }
    }
  }

  const baseUrl = server.resolvedUrls?.local[0];
  if (!baseUrl) {
    await server.close();
    throw new Error('Missing Vite server URL');
  }

  return {
    server,
    baseUrl,
    close: () => server.close(),
  };
}
