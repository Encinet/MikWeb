export async function loadJoinCaptcha(apiEndpoint: string): Promise<void> {
  // Cap runs challenge code in a sandboxed frame. Only fetch it from the configured site.
  const challenge = `${apiEndpoint}challenge`;
  const redeem = `${apiEndpoint}redeem`;
  window.CAP_CUSTOM_FETCH = (input, options) => {
    if (
      options?.method !== 'POST' ||
      (input !== challenge && input !== `${challenge}?wasm=0` && input !== redeem)
    ) {
      return Promise.reject(new Error('Unexpected Cap request'));
    }
    return fetch(input, { ...options, redirect: 'error', credentials: 'omit' });
  };

  window.CAP_CUSTOM_WASM_URL = new URL(
    '@cap.js/wasm/browser/cap_wasm_bg.wasm',
    import.meta.url,
  ).href;
  window.CAP_CUSTOM_HASHWX_URL = new URL('@cap.js/wasm/browser/hashwx.wasm', import.meta.url).href;
  // Cap requests this classic script only if native decompression is unavailable.
  window.CAP_PAKO_URL = new URL('pako-inflate-umd', import.meta.url).href;
  window.CAP_SCRIPT_NONCE = document.head.querySelector<HTMLScriptElement>(
    'script[data-mikweb-bootstrap][nonce]',
  )?.nonce;
  window.CAP_ISOLATE = true;

  await import('cap-widget');
  if (!window.customElements.get('cap-widget')) throw new Error('Cap did not load');
}
