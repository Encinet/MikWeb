import type { AppLocale } from '@/shared/i18n/routing';

// The root error boundary renders without an intl provider or the full catalogs.
import messages from '../../../../messages/page-error.json';

export function getErrorContent(locale: AppLocale) {
  return messages[locale];
}
