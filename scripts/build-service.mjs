#!/usr/bin/env node
// Bundles a service/gateway entrypoint with esbuild. Workspace packages (@insurance/*)
// are inlined; third-party packages stay external and come from `npm ci --omit=dev`.
import { build } from 'esbuild';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('usage: build-service.mjs <workspace-dir>');
await build({
  entryPoints: [path.join(dir, 'src/main.ts')],
  outfile: path.join(dir, 'dist/main.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  plugins: [
    {
      name: 'externalize-third-party',
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) => {
          // Keep the entry file and absolute paths (e.g. C:\... on Windows) in the bundle.
          if (args.kind === 'entry-point' || path.isAbsolute(args.path)) return undefined;
          if (args.path.startsWith('@insurance/') || args.path.startsWith('node:')) return undefined;
          return { path: args.path, external: true };
        });
      },
    },
  ],
});
console.log(`built ${dir}/dist/main.js`);
