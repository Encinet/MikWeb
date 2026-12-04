'use client';

import { useLocale } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { type ChatTranslationResult, translateChatText } from '@/modules/chat/lib/chat-translation';
import type { ChatContent } from '@/modules/chat/model/chat-protocol';

type TranslationState =
  | ChatTranslationResult
  | { kind: 'working'; progress?: number }
  | { kind: 'failed' };

export function useChatMessageTranslation(content: ChatContent | null) {
  const locale = useLocale();
  const request = useRef<AbortController | null>(null);
  const [translation, setTranslation] = useState<TranslationState | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  function toggleTranslation() {
    if (request.current || translation?.kind === 'translated' || translation?.kind === 'chooseSource') {
      request.current?.abort();
      request.current = null;
      setTranslation(null);
      return;
    }
    void translateFrom(translation?.kind === 'continue' ? translation.sourceLanguage : undefined);
  }

  async function translateFrom(sourceLanguage?: string) {
    if (request.current) return;
    const text = content?.map((part) => part.text).join('');
    if (!text?.trim()) return;

    const operation = new AbortController();
    request.current = operation;
    setTranslation({ kind: 'working' });
    try {
      const result = await translateChatText(
        text,
        locale,
        sourceLanguage,
        operation.signal,
        (progress) => setTranslation({ kind: 'working', progress }),
      );
      if (!operation.signal.aborted) setTranslation(result);
    } catch {
      if (!operation.signal.aborted) setTranslation({ kind: 'failed' });
    } finally {
      if (request.current === operation) request.current = null;
    }
  }

  return { locale, translation, toggleTranslation, translateFrom };
}
