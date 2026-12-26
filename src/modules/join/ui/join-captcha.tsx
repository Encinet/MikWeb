'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { createElement, useEffect, useEffectEvent, useState } from 'react';

import { loadJoinCaptcha } from '@/modules/join/lib/load-join-captcha';
import type { JoinCaptchaConfig } from '@/modules/join/model/join-captcha';
import { isCapToken } from '@/modules/join/model/join-captcha';
import { isRecord } from '@/shared/lib/is-record';

function isActiveWidget(event: Event) {
  return event.currentTarget instanceof HTMLElement && event.currentTarget.isConnected;
}

export function JoinCaptcha({
  config,
  onVerified,
  onError,
  onCancel,
}: {
  config: JoinCaptchaConfig;
  onVerified: (token: string) => void;
  onError: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations('join.captcha');
  const locale = useLocale();
  const { resolvedTheme } = useTheme();
  const [loadedEndpoint, setLoadedEndpoint] = useState<string>();
  const failed = useEffectEvent(onError);
  const { apiEndpoint } = config;

  useEffect(() => {
    let active = true;
    const fail = () => {
      if (!active) return;
      active = false;
      window.clearTimeout(timer);
      failed();
    };
    const timer = window.setTimeout(fail, 12_000);
    void loadJoinCaptcha(apiEndpoint).then(() => {
      window.clearTimeout(timer);
      if (active) setLoadedEndpoint(apiEndpoint);
    }, fail);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [apiEndpoint]);

  return (
    <div className="join-captcha">
      {loadedEndpoint === apiEndpoint ? (
        createElement('cap-widget', {
          // Cap observes theme changes and reads the locale on connection.
          key: locale,
          'data-cap-api-endpoint': apiEndpoint,
          'data-cap-lang': locale.toLowerCase(),
          'data-cap-theme':
            resolvedTheme === 'dark' || resolvedTheme === 'light' ? resolvedTheme : undefined,
          'data-cap-i18n-initial-state': t('verify'),
          'data-cap-i18n-error-label': t('failed'),
          onsolve(event: Event) {
            if (!isActiveWidget(event)) return;
            const detail: unknown = event instanceof CustomEvent ? event.detail : undefined;
            if (isRecord(detail) && isCapToken(detail.token)) onVerified(detail.token);
          },
          onerror(event: Event) {
            if (isActiveWidget(event)) onError();
          },
        })
      ) : (
        <p className="join-captcha-loading" role="status">
          {t('loading')}
        </p>
      )}
      <button type="button" className="ui-action-button join-captcha-cancel" onClick={onCancel}>
        {t('cancel')}
      </button>
    </div>
  );
}
