// Génère public/inventaire/vendor/barcode-detector/ : le polyfill BarcodeDetector (ZXing) en un seul module ES
// et son fichier .wasm, servis par notre serveur (aucun CDN). À relancer après une mise à jour du paquet :
//   npm run vendor:barcode
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'inventaire', 'vendor', 'barcode-detector');
const require = createRequire(import.meta.url);
mkdirSync(outDir, { recursive: true });

const wasm = require.resolve('zxing-wasm/reader/zxing_reader.wasm');
copyFileSync(wasm, join(outDir, 'zxing_reader.wasm'));

await build({
  stdin: {
    contents: `
      import { prepareZXingModule } from 'barcode-detector/polyfill';
      prepareZXingModule({
        overrides: {
          locateFile: (path, prefix) => (path.endsWith('.wasm') ? '/inventaire/vendor/barcode-detector/zxing_reader.wasm' : prefix + path),
        },
      });
      export const polyfilled = true;
    `,
    resolveDir: root,
    loader: 'js',
  },
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2020',
  legalComments: 'none',
  outfile: join(outDir, 'polyfill.js'),
});
console.log('Polyfill BarcodeDetector écrit dans', outDir);
