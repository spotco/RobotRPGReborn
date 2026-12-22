import { build } from 'esbuild';
import fs from 'node:fs';

fs.mkdirSync('tmp', { recursive: true });

await build({
  entryPoints: ['tests/combat-v3.test.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: 'tmp/combat-v3-bundle.mjs',
  sourcemap: false,
  logLevel: 'info',
});
