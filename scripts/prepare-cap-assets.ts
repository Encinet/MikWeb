import { dirname, join } from 'node:path';

import wasm from '@cap.js/wasm/package.json';
import { file, write } from 'bun';

const widgetRoot = dirname(require.resolve('cap-widget/package.json'));
const widgetSource = await file(join(widgetRoot, 'src/cap.js')).text();
const expectedWasmVersion = widgetSource.match(/\bWASM_VERSION\s*=\s*["']([^"']+)["']/)?.[1];
if (expectedWasmVersion !== wasm.version) {
  throw new Error(
    `Cap widget expects WASM ${expectedWasmVersion ?? '(unknown)'}, installed ${wasm.version}; update cap-widget and @cap.js/wasm together`,
  );
}

// Turbopack emits the runtime assets. Keep their notices available at stable URLs.
const output = join(import.meta.dirname, '../public/vendor/cap');
const pakoRoot = dirname(require.resolve('pako/package.json'));
await Promise.all([
  write(join(output, 'CAP-LICENSE'), file(join(widgetRoot, 'LICENSE'))),
  write(join(output, 'PAKO-LICENSE'), file(join(pakoRoot, 'LICENSE'))),
]);
