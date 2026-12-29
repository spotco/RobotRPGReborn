import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';

const CONTENT_MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.dsl': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

function copyDirRecursive(srcDir: string, dstDir: string): void {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function createContentMiddleware(contentRoot: string) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    const rawUrl = req.url ?? '';
    const pathname = rawUrl.split('?')[0];
    if (!pathname.startsWith('/content/')) {
      next();
      return;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname.slice('/content/'.length));
    } catch {
      res.statusCode = 400;
      res.end('Bad request URL encoding');
      return;
    }
    const safeRel = path.normalize(decoded).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.resolve(contentRoot, safeRel);
    if (!fullPath.startsWith(contentRoot + path.sep) && fullPath !== contentRoot) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) {
        next();
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.setHeader('Content-Type', CONTENT_MIME[ext] ?? 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.end(fs.readFileSync(fullPath));
    } catch {
      res.statusCode = 404;
      res.end('Not found');
    }
  };
}

function serveAndCopyContentPlugin(): Plugin {
  let rootDir = process.cwd();
  let outDir = 'dist';
  return {
    name: 'robotrpg-content-static',
    configResolved(config) {
      rootDir = config.root;
      outDir = config.build.outDir;
    },
    configureServer(server) {
      const contentRoot = path.resolve(rootDir, 'content');
      server.middlewares.use(createContentMiddleware(contentRoot));
    },
    configurePreviewServer(server) {
      const contentRoot = path.resolve(rootDir, 'content');
      server.middlewares.use(createContentMiddleware(contentRoot));
    },
    closeBundle() {
      const srcContent = path.resolve(rootDir, 'content');
      const dstContent = path.resolve(rootDir, outDir, 'content');
      copyDirRecursive(srcContent, dstContent);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [serveAndCopyContentPlugin()],
  server: {
    port: 5179,
    strictPort: true,
  },
  preview: {
    port: 4179,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
