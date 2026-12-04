type Availability = 'unavailable' | 'downloadable' | 'downloading' | 'available';
type OperationOptions = { signal: AbortSignal };
type ModelOptions = OperationOptions & { monitor?: (monitor: EventTarget) => void };
type LanguagePair = { sourceLanguage: string; targetLanguage: string };

// Only the browser APIs used here, without adding globals to the rest of the app.
type TranslationWindow = Window & {
  LanguageDetector?: {
    availability(): Promise<Availability>;
    create(options: ModelOptions): Promise<{
      detect(text: string, options: OperationOptions): Promise<
        { detectedLanguage: string; confidence: number }[]
      >;
      destroy(): void;
    }>;
  };
  Translator?: {
    availability(pair: LanguagePair): Promise<Availability>;
    create(options: LanguagePair & ModelOptions): Promise<{
      translate(text: string, options: OperationOptions): Promise<string>;
      destroy(): void;
    }>;
  };
};

export type ChatTranslationResult =
  | { kind: 'translated'; text: string }
  | { kind: 'continue'; sourceLanguage: string }
  | { kind: 'chooseSource' | 'unavailable' | 'unchanged' };

function browserTranslation() {
  return typeof window === 'undefined' ? undefined : (window as TranslationWindow);
}

export function supportsChatTranslation() {
  return !!browserTranslation()?.Translator;
}

function translationLanguage(tag: string) {
  const locale = new Intl.Locale(tag);
  if (locale.language === 'zh' && locale.maximize().script === 'Hant') return 'zh-Hant';
  return locale.language;
}

async function detectChatLanguage(
  api: TranslationWindow['LanguageDetector'],
  text: string,
  signal: AbortSignal,
  monitor: ModelOptions['monitor'],
): Promise<string | undefined> {
  if (!api) return;
  try {
    const availability = await api.availability();
    signal.throwIfAborted();
    if (availability === 'unavailable') return;

    const detector = await api.create({
      signal,
      monitor: availability === 'available' ? undefined : monitor,
    });
    try {
      const [guess] = await detector.detect(text, { signal });
      if (guess && guess.confidence >= 0.5 && guess.detectedLanguage !== 'und') {
        return translationLanguage(guess.detectedLanguage);
      }
    } finally {
      detector.destroy();
    }
  } catch {
    signal.throwIfAborted();
  }
}

export async function translateChatText(
  text: string,
  locale: string,
  sourceLanguage: string | undefined,
  signal: AbortSignal,
  onProgress: (progress: number | undefined) => void,
): Promise<ChatTranslationResult> {
  const { LanguageDetector, Translator } = browserTranslation() ?? {};
  if (!Translator) return { kind: 'unavailable' };
  function monitor(target: EventTarget) {
    target.addEventListener('downloadprogress', (event) => {
      const { loaded, total } = event as ProgressEvent;
      if (!signal.aborted && total > 0) {
        onProgress(loaded < total ? Math.floor((100 * loaded) / total) : undefined);
      }
    });
  }

  sourceLanguage ??= await detectChatLanguage(LanguageDetector, text, signal, monitor);
  if (!sourceLanguage) return { kind: 'chooseSource' };
  const targetLanguage = translationLanguage(locale);
  if (sourceLanguage === targetLanguage) return { kind: 'unchanged' };
  const pair = { sourceLanguage, targetLanguage };
  signal.throwIfAborted();
  const availability = await Translator.availability(pair);
  signal.throwIfAborted();
  if (availability === 'unavailable') return { kind: 'unavailable' };
  // Detecting the language or downloading its model can exhaust the original activation.
  if (availability === 'downloadable' && navigator.userActivation?.isActive === false) {
    return { kind: 'continue', sourceLanguage };
  }

  const translator = await Translator.create({
    ...pair,
    signal,
    monitor: availability === 'available' ? undefined : monitor,
  });
  try {
    const translated = await translator.translate(text, { signal });
    const trimmed = translated.trim();
    return !trimmed || trimmed === text.trim()
      ? { kind: 'unchanged' }
      : { kind: 'translated', text: translated };
  } finally {
    translator.destroy();
  }
}
