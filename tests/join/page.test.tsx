// @vitest-environment happy-dom

import { onTestFinished, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { NextIntlClientProvider } from 'next-intl';
import { ThemeProvider, useTheme } from 'next-themes';
import { act } from 'react';

import type { JoinPageData } from '@/modules/join/model/join-group';
import { JoinPage } from '@/modules/join/ui/join-page';

import en from '../../messages/en.json';
import zh from '../../messages/zh-CN.json';
import { test } from '../support/dom-test';
import { joinPageData } from './join-fixture';

// Reuse the registration when Bun reruns the file in the same window.
await vi.mock('cap-widget', () => {
  if (!window.customElements.get('cap-widget')) {
    window.customElements.define('cap-widget', class extends window.HTMLElement {});
  }
  return {};
});

function code(value = '123456', milliseconds = 60000) {
  const serverTime = Date.now();
  return Response.json({ code: value, serverTime, expiresAt: serverTime + milliseconds });
}

function page(locale: 'zh-CN' | 'en', data: JoinPageData = joinPageData) {
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'zh-CN' ? zh : en}
      timeZone="Asia/Singapore"
    >
      <JoinPage {...data} />
    </NextIntlClientProvider>
  );
}

function button(container: ParentNode, index = 0) {
  const value = container.querySelectorAll<HTMLButtonElement>('.join-group-actions button')[index];
  assert.ok(value);
  return value;
}

async function verify(container: ParentNode, index = 0) {
  const group = container.querySelectorAll('.join-group')[index];
  const widget = group?.querySelector<HTMLElement>('cap-widget');
  assert.ok(widget);
  widget.tabIndex = 0;
  widget.focus();
  await act(async () =>
    widget.dispatchEvent(new CustomEvent('solve', { detail: { token: 'test-token' } })),
  );
}

async function getCode(container: ParentNode, index = 0) {
  await act(async () => button(container, index).click());
  await verify(container, index);
}

test('changing the site theme keeps the active Cap challenge and keyboard focus', async ({
  view,
}) => {
  onTestFinished(() => localStorage.removeItem('join-test-theme'));
  let changeTheme: (theme: string) => void;
  function ThemedPage() {
    changeTheme = useTheme().setTheme;
    return page('en');
  }

  await view.render(
    <ThemeProvider
      defaultTheme="dark"
      enableSystem={false}
      storageKey="join-test-theme"
      scriptProps={{ type: 'text/plain' }}
    >
      <ThemedPage />
    </ThemeProvider>,
  );
  await act(async () => button(view.container).click());
  const widget = view.container.querySelector('cap-widget');
  assert.ok(widget);
  assert.equal(widget.dataset.capTheme, 'dark');
  widget.tabIndex = 0;
  widget.focus();
  await act(async () => changeTheme('light'));
  assert.equal(widget.dataset.capTheme, 'light');
  assert.equal(view.container.querySelector('cap-widget'), widget);
  assert.equal(document.activeElement, widget);
});

test('Cap configures its inflater and isolated frame without native decompression', async ({
  view,
}) => {
  vi.stubGlobal('DecompressionStream', undefined);
  await view.render(page('en'));
  await act(async () => button(view.container).click());
  assert.ok(view.container.querySelector('cap-widget'));
  assert.ok(window.CAP_PAKO_URL);
  assert.ok(window.CAP_CUSTOM_WASM_URL && window.CAP_CUSTOM_HASHWX_URL);
  assert.equal(window.CAP_ISOLATE, true);
});

test('detached Cap events cannot resolve or fail a new challenge', async ({ view }) => {
  const fetchCode = vi.fn(async () => code());
  vi.stubGlobal('fetch', fetchCode);
  await view.render(page('en'));
  await act(async () => button(view.container).click());
  const previous = view.container.querySelector<HTMLElement>('cap-widget')!;
  await act(async () =>
    view.container.querySelector<HTMLButtonElement>('.join-captcha-cancel')!.click(),
  );
  await act(async () => button(view.container).click());
  const current = view.container.querySelector<HTMLElement>('cap-widget')!;
  assert.ok(current && previous && previous !== current);
  await act(async () => {
    previous.dispatchEvent(new CustomEvent('solve', { detail: { token: 'stale' } }));
    previous.dispatchEvent(new CustomEvent('error'));
    current.dispatchEvent(new CustomEvent('solve', { detail: { token: 'invalid token' } }));
  });
  assert.equal(fetchCode.mock.calls.length, 0);
  assert.ok(current.isConnected);
  await act(async () => {
    current.dispatchEvent(new CustomEvent('error'));
  });
  assert.ok(!current.isConnected);
  assert.match(
    view.container.querySelector('.join-message')!.textContent,
    /verification is unavailable/i,
  );
});

test('selected and button-copied codes preserve all six digits; expiry restores the request action', async ({
  view,
}) => {
  let now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('fetch', async () => code('012345'));
  await view.render(page('zh-CN'));
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  button(view.container).focus();
  await getCode(view.container);
  const output = view.container.querySelector('output');
  assert.ok(output);
  const range = document.createRange();
  range.selectNodeContents(output);
  assert.equal(range.toString(), '012345', 'manual selection contains no formatting spaces');
  assert.equal(view.container.querySelectorAll('.join-group-actions a').length, 2);
  assert.equal(document.activeElement, view.container.querySelector('.copy-button'));
  assert.equal(button(view.container).textContent, '复制入群码');
  await act(async () => button(view.container).click());
  assert.deepEqual(copy.mock.calls, [['012345']]);
  assert.ok(view.container.querySelector('.join-group-actions a.ui-action-button--primary'));
  assert.match(
    view.container.querySelector('.join-message')?.textContent ?? '',
    /粘贴到 QQ 入群验证/,
  );
  now += 31_000;
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(view.container.querySelector('output')?.textContent, '012345');
  now += 30_000;
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(view.container.querySelector('output'), null);
  assert.equal(button(view.container).textContent, '重新获取');
  assert.equal(document.activeElement, button(view.container));
  assert.equal(view.container.querySelectorAll('.join-group-actions a').length, 2);
  assert.equal(
    view.container.querySelector('.join-matrix-link')?.getAttribute('href'),
    joinPageData.matrixUrl,
  );
});

test('requests wait for Cap and never reuse its consumed token after a stale response', async ({
  view,
}) => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let requests = 0;
  vi.stubGlobal('fetch', async (_input: RequestInfo | URL, options?: RequestInit) => {
    requests++;
    assert.deepEqual(JSON.parse(String(options?.body)), { group: '1', token: 'test-token' });
    return code('123456', 1);
  });
  await view.render(page('zh-CN'));
  await act(async () => button(view.container).click());
  assert.equal(requests, 0);
  assert.equal(view.container.querySelector('output'), null);
  assert.equal(view.container.querySelectorAll('cap-widget').length, 1);
  assert.equal(button(view.container).disabled, true);
  await verify(view.container);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  assert.equal(view.container.querySelector('output'), null);
  assert.equal(requests, 1);
  await act(async () => button(view.container).click());
  assert.equal(view.container.querySelectorAll('cap-widget').length, 1);
  assert.equal(requests, 1);
});

test('missing Cap configuration cannot expose an unprotected code request action', async ({
  view,
}) => {
  await view.render(page('en', { ...joinPageData, captcha: null }));
  await act(async () => button(view.container).click());
  assert.equal(view.container.querySelector('cap-widget'), null);
  assert.match(
    view.container.querySelector('.join-message')?.textContent ?? '',
    /verification is unavailable/i,
  );
  assert.equal(view.container.querySelectorAll('.join-group-actions a').length, 2);
});
