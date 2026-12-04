import assert from 'node:assert/strict';
import { test } from 'node:test';
import { supportsChatTranslation, translateChatText } from '@/modules/chat/lib/chat-translation';
import { createBrowserEnvironment } from '../support/browser-environment';

test('starting a language pack after activation expires requires another click and reuses detection', async () => {
  const browser = createBrowserEnvironment();
  const activation = { isActive: true };
  const calls: string[] = [];
  const original = '我們在橋邊見。';
  const translated = '我们在桥边见。';
  Object.defineProperty(navigator, 'userActivation', { value: activation });
  Object.assign(window, {
    LanguageDetector: {
      async availability() { return 'downloadable'; },
      async create() {
        activation.isActive = false;
        return {
          async detect(text: string) {
            assert.equal(text, original);
            calls.push('detect');
            return [{ detectedLanguage: 'zh-TW', confidence: 0.99 }];
          },
          destroy() { calls.push('destroy detector'); },
        };
      },
    },
    Translator: {
      async availability(pair: unknown) {
        assert.deepEqual(pair, { sourceLanguage: 'zh-Hant', targetLanguage: 'zh' });
        return 'downloadable';
      },
      async create() {
        assert.equal(activation.isActive, true);
        return {
          async translate(text: string) {
            assert.equal(text, original);
            calls.push('translate');
            return translated;
          },
          destroy() { calls.push('destroy translator'); },
        };
      },
    },
  });
  try {
    assert.equal(supportsChatTranslation(), true);
    const { signal } = new AbortController();
    const onProgress = () => {};
    const first = await translateChatText(original, 'zh-CN', undefined, signal, onProgress);
    assert.deepEqual(first, { kind: 'continue', sourceLanguage: 'zh-Hant' });
    assert.deepEqual(calls, ['detect', 'destroy detector']);

    activation.isActive = true;
    assert.equal(first.kind, 'continue');
    assert.deepEqual(
      await translateChatText(original, 'zh-CN', first.sourceLanguage, signal, onProgress),
      { kind: 'translated', text: translated },
    );
    assert.deepEqual(calls, ['detect', 'destroy detector', 'translate', 'destroy translator']);
  } finally {
    await browser.close();
  }
});

test('translation accepts an explicit source when the browser lacks language detection', async () => {
  const browser = createBrowserEnvironment();
  Object.assign(window, {
    Translator: {
      async availability(pair: unknown) {
        assert.deepEqual(pair, { sourceLanguage: 'fr', targetLanguage: 'en' });
        return 'available';
      },
      async create() {
        return {
          async translate() { return 'See you at the bridge.'; },
          destroy() {},
        };
      },
    },
  });
  try {
    assert.equal(supportsChatTranslation(), true);
    const { signal } = new AbortController();
    const original = 'On se retrouve au pont.';
    const onProgress = () => {};
    assert.deepEqual(
      await translateChatText(original, 'en', undefined, signal, onProgress),
      { kind: 'chooseSource' },
    );
    assert.deepEqual(
      await translateChatText(original, 'en', 'fr', signal, onProgress),
      { kind: 'translated', text: 'See you at the bridge.' },
    );
  } finally {
    await browser.close();
  }
});

test('an abort during availability prevents creating a browser translation session', async () => {
  const browser = createBrowserEnvironment();
  const controller = new AbortController();
  Object.assign(window, {
    LanguageDetector: {},
    Translator: {
      async availability() {
        controller.abort();
        return 'available';
      },
      async create() { assert.fail('Created a translator after cancellation'); },
    },
  });
  try {
    await assert.rejects(
      translateChatText('Meet me by the bridge.', 'zh-CN', 'en', controller.signal, () => {}),
      { name: 'AbortError' },
    );
  } finally {
    await browser.close();
  }
});
