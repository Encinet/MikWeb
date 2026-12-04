'use client';

import { ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import { decode, publicKey } from '@/modules/chat/lib/connection/private/format';
import {
  deviceFingerprint,
  type IdentityControls,
  type IdentityRecoveryControls,
  type IdentityView,
} from '@/modules/chat/lib/connection/private/identity';
import { useCopyFeedback } from '@/shared/hooks/use-copy-feedback';
import { hasTranslationKey } from '@/shared/i18n/has-translation-key';
import { AppDialog } from '@/shared/ui/dialog/app-dialog';

function Copy({ value, label }: { value: string; label: string }) {
  const t = useTranslations('common.actions');
  const clipboard = useCopyFeedback(value);
  return (
    <>
      <button
        type="button"
        className="chat-text-button"
        disabled={clipboard.copying}
        onClick={() => void clipboard.copy()}
      >
        {clipboard.status === 'copied' ? t('copied') : label}
      </button>
      {clipboard.status === 'error' && <span role="status">{t('copyHelp')}</span>}
    </>
  );
}

function usePrivateError() {
  const t = useTranslations('chat.errors');
  return (error: unknown) => {
    const code = error instanceof Error ? error.message : typeof error === 'string' ? error : 'default';
    return t(hasTranslationKey(t, code) ? code : 'private_identity_unavailable');
  };
}

export function ChatPrivateContact({
  identity: { ready, request },
  contact,
  close,
}: {
  identity: IdentityControls;
  contact: { uuid: string; name: string };
  close: () => void;
}) {
  const t = useTranslations('chat.privateIdentity');
  const describe = usePrivateError();
  const [view, setView] = useState<Extract<IdentityView, { type: 'contact' }>>();
  const [error, setError] = useState<unknown>();
  const [expected, setExpected] = useState('');
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    setView(undefined);
    setError(undefined);
    if (!ready) return;
    const controller = new AbortController();
    void request({ type: 'contact', owner: contact.uuid }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted && result.type === 'contact') setView(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error);
      });
    return () => controller.abort();
  }, [ready, request, contact.uuid]);

  return (
    <AppDialog
      isOpen
      icon={<ShieldCheck size={20} />}
      title={t('verifyTitle', { name: contact.name })}
      onClose={close}
    >
      <div className="chat-identity-settings">
        {!ready ? <p role="status">{describe('private_identity_unavailable')}</p> : null}
        {ready && !view && !error ? <p role="status">{t('checking')}</p> : null}
        {view?.own && (
          <div>
            <strong>{t('ownFingerprint')}</strong> <code>{view.own}</code>
            <Copy value={view.own} label={t('copyFingerprint')} />
          </div>
        )}
        {view?.other ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setChecking(true);
              setError(undefined);
              void request({ type: 'contact', owner: contact.uuid, fingerprint: expected.trim() })
                .then((result) => {
                  if (result.type === 'contact') setView(result);
                  setExpected('');
                })
                .catch(setError)
                .finally(() => setChecking(false));
            }}
          >
            <strong>{t(view.pin ?? 'unchecked')}</strong>
            <p>{t('verificationInstruction')}</p>
            <p>
              <code>{view.other}</code>
            </p>
            <label>
              {t('verifiedFingerprint')}
              <input
                value={expected}
                maxLength={64}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setExpected(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="chat-text-button"
              disabled={!ready || checking || expected.trim().length !== 64}
            >
              {t('verify')}
            </button>
          </form>
        ) : view ? (
          <p role="status">{t('peerUnavailable')}</p>
        ) : null}
        {!!error && <p role="alert">{describe(error)}</p>}
      </div>
    </AppDialog>
  );
}

export function ChatPrivateDevices({
  identity: { ready, request },
  recovery,
}: {
  identity: IdentityControls;
  recovery: IdentityRecoveryControls;
}) {
  const t = useTranslations('chat.privateIdentity');
  const describe = usePrivateError();
  const [view, setView] = useState<Extract<IdentityView, { type: 'devices' }>>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState('');
  const [candidate, setCandidate] = useState<{ key: string; fingerprint: string }>();
  const [recover, setRecover] = useState(false);
  const [reload, setReload] = useState(0);

  const refresh = () => setReload((value) => value + 1);
  useEffect(() => {
    if (!ready) {
      setView(undefined);
      return;
    }
    const controller = new AbortController();
    void request({ type: 'devices' }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted && result.type === 'devices') setView(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error);
      });
    return () => controller.abort();
  }, [ready, request, reload]);

  function run(action: () => Promise<unknown>, recoveryVersion?: number) {
    setBusy(true);
    setError(undefined);
    void action()
      .then(refresh)
      .catch((error) => {
        if (recoveryVersion !== undefined && error instanceof Error && error.message === 'reauthentication_required') {
          recovery.reauthenticate(recoveryVersion);
        } else {
          setError(error);
        }
      })
      .finally(() => setBusy(false));
  }

  const record = view?.record;
  const working = busy || !ready || recovery.pending;
  const revoke = (key: string) => {
    if (record) run(() => request({ type: 'revokeDevice', version: record.version, key }));
  };
  const reset = (version: number) =>
    run(async () => {
      await request({ type: 'recoverRoot', version });
      setRecover(false);
    }, version);
  return (
    <div className="chat-identity-settings">
      <p>{t('devicesInstruction')}</p>
      {view?.device && (
        <div>
          <strong>{t('thisDevice')}</strong> <code>{view.device.fingerprint}</code>
          <Copy value={view.device.key} label={t('copyDevice')} />
        </div>
      )}
      {view && record ? (
        <>
          <p>
            {view.approved ? t('deviceApproved') : t('devicePending')}
          </p>
          <div>
            <strong>{t('ownFingerprint')}</strong> <code>{record.root}</code>
            <Copy value={record.root} label={t('copyFingerprint')} />
          </div>
          {view.devices.length > 0 && (
            <ul>
              {view.devices.map((device) => (
                <li key={device.fingerprint}>
                  <code>{device.fingerprint}</code>
                  {device.key === view.device.key ? <span>{t('thisDevice')}</span> : null}
                  {view.manage ? (
                    <button
                      type="button"
                      className="chat-text-button"
                      disabled={working}
                      aria-label={t('revokeNamedDevice', { fingerprint: device.fingerprint })}
                      onClick={() => revoke(device.key)}
                    >
                      {t('revokeDevice')}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {view.manage && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const key = input.trim();
                setError(undefined);
                void Promise.resolve()
                  .then(() => deviceFingerprint(decode(publicKey.parse(key))))
                  .then((fingerprint) => setCandidate({ key, fingerprint }))
                  .catch(setError);
              }}
            >
              <label>
                {t('deviceKey')}
                <input
                  value={input}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={3456}
                  onChange={(event) => {
                    setInput(event.target.value);
                    setCandidate(undefined);
                  }}
                />
              </label>
              <button type="submit" disabled={working || !input.trim()} className="chat-text-button">
                {t('inspectDevice')}
              </button>
              {candidate && (
                <div>
                  <p>
                    {t('approveInstruction')} <code>{candidate.fingerprint}</code>
                  </p>
                  <button
                    type="button"
                    className="chat-text-button"
                    disabled={
                      working ||
                      view.devices.length >= 8 ||
                      view.devices.some((device) => device.key === candidate.key)
                    }
                    onClick={() =>
                      run(async () => {
                        await request({ type: 'approveDevice', version: record.version, key: candidate.key });
                        setInput('');
                        setCandidate(undefined);
                      })
                    }
                  >
                    {t('approveDevice')}
                  </button>
                </div>
              )}
            </form>
          )}
          {!recover ? (
            <button type="button" className="chat-text-button" disabled={working} onClick={() => setRecover(true)}>
              {t('recover')}
            </button>
          ) : (
            <div>
              <p role="status">{t('recoverInstruction')}</p>
              <button type="button" className="chat-text-button" disabled={working} onClick={() => reset(record.version)}>
                {t('recoverConfirm')}
              </button>
              <button
                type="button"
                className="chat-text-button"
                disabled={working}
                onClick={() => setRecover(false)}
              >
                {t('cancel')}
              </button>
            </div>
          )}
        </>
      ) : !error ? (
        <p role="status">{ready || recovery.pending ? t('checking') : describe('private_identity_unavailable')}</p>
      ) : null}
      <button
        type="button"
        className="chat-text-button"
        disabled={working}
        onClick={() => {
          setError(undefined);
          refresh();
        }}
      >
        {t('refresh')}
      </button>
      {(!!error || recovery.error) && <p role="alert">{describe(error ?? recovery.error)}</p>}
    </div>
  );
}
