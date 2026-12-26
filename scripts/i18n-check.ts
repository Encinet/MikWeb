import type { MessageFormatElement } from '@formatjs/icu-messageformat-parser';
import { isStructurallySame, parse } from '@formatjs/icu-messageformat-parser';

import enMessages from '../messages/en.json';
import errorMessages from '../messages/page-error.json';
import zhMessages from '../messages/zh-CN.json';
import { SITE_SHORT_NAME, SITE_TRANSLATION_VALUES } from '../src/shared/config/site-config';
import { type AppLocale, routing } from '../src/shared/i18n/routing';
import { formatEnglishHeading, isEnglishHeadingKey } from './lib/english-headings';

const identityLiterals = [...Object.values(SITE_TRANSLATION_VALUES), SITE_SHORT_NAME];
const identityPattern = new RegExp(
  `\\b(?:${identityLiterals.map(RegExp.escape).join('|')})\\b`,
  'u',
);

const errors: string[] = [];

function flattenMessages(
  locale: AppLocale,
  value: unknown,
  path = '',
  result = new Map<string, MessageFormatElement[]>(),
) {
  if (typeof value === 'string') {
    if (!value.trim()) throw new Error(`Empty translation: ${path}`);
    if (identityPattern.test(value)) {
      throw new Error(`Hardcoded site identity: ${path}; use shared translation values`);
    }
    if (locale === 'en' && isEnglishHeadingKey(path)) {
      const expected = formatEnglishHeading(value);
      if (value !== expected) errors.push(`en: ${path}: use title case: ${expected}`);
    }
    try {
      result.set(path, parse(value));
    } catch (cause) {
      throw new Error(`Invalid ICU message: ${path}`, { cause });
    }
    return result;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Expected a translation or namespace: ${path}`);
  }
  const entries = Object.entries(value);
  if (!entries.length) throw new Error(`Empty translation namespace: ${path}`);
  for (const [key, child] of entries) {
    if (key.includes('.'))
      throw new Error(`Translation keys must not contain dots: ${path}.${key}`);
    flattenMessages(locale, child, path ? `${path}.${key}` : key, result);
  }
  return result;
}

const catalogs = { 'zh-CN': zhMessages, en: enMessages } satisfies Record<AppLocale, unknown>;

function checkCatalog(locale: AppLocale) {
  const messages = flattenMessages(locale, {
    ...catalogs[locale],
    pageError: errorMessages[locale],
  });
  console.log(`[i18n:check] ${locale}: ${messages.size} messages`);
  return messages;
}

const reference = checkCatalog(routing.defaultLocale);
for (const locale of routing.locales) {
  if (locale === routing.defaultLocale) continue;
  const current = checkCatalog(locale);
  for (const [key, message] of reference) {
    const translated = current.get(key);
    if (translated === undefined) errors.push(`${locale}: missing ${key}`);
    else {
      const comparison = isStructurallySame(message, translated);
      if (!comparison.success) {
        errors.push(`${locale}: ${key}: ${comparison.error?.message}`);
      }
    }
  }
  for (const key of current.keys()) {
    if (!reference.has(key)) errors.push(`${locale}: unexpected ${key}`);
  }
}

if (errors.length) throw new Error(errors.join('\n'));
