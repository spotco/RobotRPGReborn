import { build } from 'esbuild';
import fs from 'node:fs';

fs.mkdirSync('dist', { recursive: true });

await build({
  entryPoints: ['tools/combat-cli.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: 'dist/combat-cli.mjs',
  sourcemap: false,
  logLevel: 'info',
});
