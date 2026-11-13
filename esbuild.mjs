// Bundles the extension into dist/extension.js.
//   node esbuild.mjs               one-off development build (with source maps)
//   node esbuild.mjs --production  minified build used for packaging
//   node esbuild.mjs --watch       rebuild on change (used by the F5 launch config)
import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

const ctx = await esbuild.context({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  outfile: 'dist/extension.js',
  external: ['vscode'],
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
  logLevel: 'info',
});

if (watch) {
  await ctx.watch();
  console.log('[watch] build finished, watching for changes...');
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
