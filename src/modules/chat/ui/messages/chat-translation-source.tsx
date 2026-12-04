'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useId } from 'react';

// Chrome's published language packs. Availability is checked for the selected pair.
const SOURCE_LANGUAGES = [
  'ar', 'bg', 'bn', 'cs', 'da', 'de', 'el', 'en', 'es', 'fi', 'fr', 'he', 'hi',
  'hr', 'hu', 'id', 'it', 'ja', 'kn', 'ko', 'lt', 'mr', 'nl', 'no', 'pl',
  'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'ta', 'te', 'th', 'tr', 'uk', 'vi', 'zh', 'zh-Hant',
];

export function ChatTranslationSource({ onTranslate }: { onTranslate: (language: string) => void }) {
  const id = useId();
  const locale = useLocale();
  const t = useTranslations('chat.translation');
  const names = new Intl.DisplayNames(locale, { type: 'language' });
  const choices = SOURCE_LANGUAGES.map((code) => ({
    code,
    name: names.of(code === 'zh' ? 'zh-Hans' : code) ?? code,
  })).sort((a, b) => a.name.localeCompare(b.name, locale));

  return (
    <form
      className="chat-translation-source"
      aria-label={t('translate')}
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        const language = new FormData(event.currentTarget).get('sourceLanguage');
        if (typeof language === 'string' && language) onTranslate(language);
      }}
    >
      <label htmlFor={id}>{t('sourceLanguage')}</label>
      <div>
        <select id={id} name="sourceLanguage" defaultValue="" required>
          <option value="" disabled>—</option>
          {choices.map(({ code, name }) => (
            <option key={code} value={code}>{name}</option>
          ))}
        </select>
        <button type="submit" className="chat-text-button">{t('translate')}</button>
      </div>
    </form>
  );
}
