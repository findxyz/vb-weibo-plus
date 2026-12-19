import path from 'node:path';
import { build } from 'vite';
import { FRONTEND_ROOT, PLAYWRIGHT_DIST_DIR } from './vite';

export default async function globalSetup() {
  const previousNodeEnv = process.env.NODE_ENV;
  try {
    await build({
      configFile: path.join(FRONTEND_ROOT, 'vite.config.ts'),
      root: FRONTEND_ROOT,
      logLevel: 'error',
      build: {
        outDir: PLAYWRIGHT_DIST_DIR,
        emptyOutDir: true,
      },
    });
  } finally {
    if (previousNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = previousNodeEnv;
    }
  }
}
