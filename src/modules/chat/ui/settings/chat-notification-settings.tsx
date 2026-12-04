'use client';

import { Bell } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useId } from 'react';
import type { useChatNotifications } from '@/modules/chat/model/use-chat-notifications';
import { Switch } from '@/shared/ui/switch';

export type ChatNotificationControls = Pick<
  ReturnType<typeof useChatNotifications>,
  'status' | 'busy' | 'toggle' | 'preferences' | 'preferencesError' | 'updatePreferences'
>;

const scopes = ['private', 'mentions', 'public', 'staff'] as const;
const timings = ['away', 'background'] as const;
const previews = ['hidden', 'sender', 'message'] as const;
const pauseMinutes = [15, 60, 480] as const;

export function ChatNotificationSettings({
  notifications,
  staff,
}: {
  notifications: ChatNotificationControls;
  staff: boolean;
}) {
  const t = useTranslations('chat.notifications');
  const format = useFormatter();
  const id = useId();
  const { status, busy, preferences, preferencesError, updatePreferences } = notifications;
  const unavailable = status === 'unsupported' || status === 'denied';
  const error = unavailable || status === 'error' ? status : null;
  const paused = preferences.pausedUntil > Date.now();

  return (
    <div className="chat-notification-settings">
      <div className="ui-setting-row">
        <div className="ui-setting-row__label">
          <span><Bell size={18} aria-hidden="true" /></span>
          <div>
            <strong>{t('label')}</strong>
            <small id={`${id}-help`} role={error ? 'status' : undefined}>
              {t(error ?? 'whileOpen')}
            </small>
          </div>
        </div>
        <Switch
          label={t('label')}
          checked={status === 'on'}
          disabled={busy || unavailable}
          describedBy={`${id}-help`}
          onChange={() => void notifications.toggle()}
        />
      </div>
      {unavailable ? null : (
        <>
          <fieldset className="chat-notification-options">
            <legend>{t('scopeLabel')}</legend>
            <div className="chat-notification-scopes">
              {scopes.filter((scope) => scope !== 'staff' || staff).map((scope) => (
                <div key={scope}>
                  <span>{t(`scope.${scope}`)}</span>
                  <Switch
                    label={t(`scope.${scope}`)}
                    checked={preferences[scope]}
                    onChange={(checked) => updatePreferences({ [scope]: checked })}
                  />
                </div>
              ))}
            </div>
          </fieldset>
          <fieldset className="chat-notification-options">
            <legend>{t('whenLabel')}</legend>
            <div className="chat-notification-choices">
              {timings.map((when) => (
                <label key={when}>
                  <input
                    type="radio"
                    name={`${id}-when`}
                    checked={preferences.when === when}
                    onChange={() => updatePreferences({ when })}
                  />
                  {t(`when.${when}`)}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="chat-notification-options">
            <legend>{t('previewLabel')}</legend>
            <div className="chat-notification-choices">
              {previews.map((preview) => (
                <label key={preview}>
                  <input
                    type="radio"
                    name={`${id}-preview`}
                    checked={preferences.preview === preview}
                    onChange={() => updatePreferences({ preview })}
                  />
                  {t(`preview.${preview}`)}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="chat-notification-silent">
            <span>{t('silent')}</span>
            <Switch
              label={t('silent')}
              checked={preferences.silent}
              onChange={(silent) => updatePreferences({ silent })}
            />
          </div>
          {status === 'on' ? (
            <fieldset className="chat-notification-options">
              <legend>
                {paused
                  ? t('pausedUntil', {
                      time: format.dateTime(preferences.pausedUntil, { hour: 'numeric', minute: 'numeric' }),
                    })
                  : t('pauseLabel')}
              </legend>
              <div className="chat-notification-choices">
                {paused ? (
                  <button
                    type="button"
                    className="ui-action-button"
                    onClick={() => updatePreferences({ pausedUntil: 0 })}
                  >
                    {t('resume')}
                  </button>
                ) : (
                  pauseMinutes.map((minutes) => (
                    <button
                      key={minutes}
                      type="button"
                      className="ui-action-button"
                      onClick={() => updatePreferences({ pausedUntil: Date.now() + minutes * 60_000 })}
                    >
                      {t(`pause.${minutes}`)}
                    </button>
                  ))
                )}
              </div>
            </fieldset>
          ) : null}
          {preferencesError ? <p role="status">{t('saveFailed')}</p> : null}
        </>
      )}
    </div>
  );
}
