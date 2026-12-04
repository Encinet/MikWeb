import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  getRewrittenUrl,
  unstable_getResponseFromNextConfig,
} from 'next/experimental/testing/server';

import { SESSION_COOKIE_NAME } from '@/modules/auth/model/auth-cookies';
import { LOCALE_COOKIE_NAME } from '@/shared/i18n/routing';

import nextConfig from '../../next.config';

test('unmatched non-locale paths fall through to the global 404 before locale routing', async () => {
  // The config helper does not serve filesystem routes; existing assets are checked in HTTP QA.
  for (const path of [
    '/sw.js',
    '/missing-icon.png',
    '/images/missing.png',
    '/fr/missing.json',
    '/english/missing.png',
    '/zh-CN-old/missing.png',
    '/api-example/missing.png',
    '/_not-found',
  ]) {
    const response = await unstable_getResponseFromNextConfig({
      url: `https://example.test${path}`,
      nextConfig,
    });
    const destination = getRewrittenUrl(response);
    assert.ok(destination, path);
    assert.equal(new URL(destination).pathname, '/', path);
  }
});

test('locale pages and infrastructure routes keep their existing routing', async () => {
  for (const path of [
    '/',
    '/en',
    '/zh-CN',
    '/en/buildings/example',
    '/zh-CN/wiki',
    '/en/manifest.webmanifest',
    '/api',
    '/api/mcp',
    '/_next/static/chunks/example.js',
    '/_vercel/insights/script.js',
  ]) {
    const response = await unstable_getResponseFromNextConfig({
      url: `https://example.test${path}`,
      nextConfig,
    });
    assert.equal(getRewrittenUrl(response), null, path);
  }
});

test('browser session reads go directly to MikData with a cookie and to the static guest response without one', async () => {
  const url = 'https://example.test/api/auth/me';
  const guest = await unstable_getResponseFromNextConfig({
    url,
    nextConfig,
    cookies: { [LOCALE_COOKIE_NAME]: 'en', '__Host-mik_login': 'login-in-progress' },
  });
  assert.equal(getRewrittenUrl(guest), 'https://example.test/api/auth/guest.json');
  assert.equal(guest.headers.get('cache-control'), 'private, no-store');

  const withSession = await unstable_getResponseFromNextConfig({
    url,
    nextConfig,
    cookies: { [SESSION_COOKIE_NAME]: 'unverified-session' },
  });
  assert.equal(getRewrittenUrl(withSession), 'https://data.mcmik.top/auth/session');
  assert.equal(withSession.headers.get('cache-control'), 'private, no-store');
});

test('MCP routing sets the protocol CORS headers without running Proxy', async () => {
  const { headers } = await unstable_getResponseFromNextConfig({
    url: 'https://example.test/api/mcp',
    nextConfig,
  });
  assert.equal(headers.get('access-control-allow-origin'), '*');
  assert.equal(headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.ok(headers.get('access-control-allow-headers')?.includes('Mcp-Method'));
  assert.ok(headers.get('access-control-expose-headers')?.includes('Mcp-Session-Id'));
  assert.equal(headers.get('access-control-max-age'), '86400');
});

test('chat admission and authorization use the MikData rewrite', async () => {
  const response = await unstable_getResponseFromNextConfig({
    url: 'https://example.test/api/chat/connect',
    nextConfig,
    cookies: { [SESSION_COOKIE_NAME]: 'session' },
  });
  assert.equal(getRewrittenUrl(response), 'https://data.mcmik.top/chat/connect');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
});
