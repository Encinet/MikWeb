import { dirname, join } from 'node:path';

import wasm from '@cap.js/wasm/package.json';
import { file, write } from 'bun';

import { JOIN_CAPTCHA_ASSETS } from '../src/modules/join/lib/join-captcha-assets';

const publicDirectory = join(import.meta.dirname, '../public');

const wasmRoot = dirname(require.resolve('@cap.js/wasm/package.json'));
const pakoRoot = dirname(require.resolve('pako/package.json'));
const widgetRoot = dirname(require.resolve('cap-widget/package.json'));
const widgetSource = await file(join(widgetRoot, 'src/cap.js')).text();
const expectedWasmVersion = widgetSource.match(/\bWASM_VERSION\s*=\s*["']([^"']+)["']/)?.[1];
if (expectedWasmVersion !== wasm.version) {
  throw new Error(
    `Cap widget expects WASM ${expectedWasmVersion ?? '(unknown)'}, installed ${wasm.version}; update cap-widget and @cap.js/wasm together`,
  );
}

const { wasm: modulePath, hashwx, inflate } = JOIN_CAPTCHA_ASSETS;
const output = dirname(join(publicDirectory, modulePath));
await Promise.all([
  write(join(publicDirectory, modulePath), file(join(wasmRoot, 'browser/cap_wasm_bg.wasm'))),
  write(join(publicDirectory, hashwx), file(join(wasmRoot, 'browser/hashwx.wasm'))),
  write(join(publicDirectory, inflate), file(join(pakoRoot, 'dist/pako_inflate.min.js'))),
  write(join(output, 'CAP-LICENSE'), file(join(widgetRoot, 'LICENSE'))),
  write(join(output, 'PAKO-LICENSE'), file(join(pakoRoot, 'LICENSE'))),
]);
