'use client';

import { ChevronRight, Fingerprint, KeyRound, LockKeyhole, Monitor, Plus, RotateCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';

import { decode, publicKey } from '@/modules/chat/lib/connection/private/format';
import {
  deviceFingerprint,
  type IdentityControls,
  type IdentityRecoveryControls,
  type IdentityView,
} from '@/modules/chat/lib/connection/private/identity';
import { hasTranslationKey } from '@/shared/i18n/has-translation-key';
import { CopyButton } from '@/shared/ui/action/copy-button';
import { AppDialog } from '@/shared/ui/dialog/app-dialog';
import { LoadingState, ProgressRing } from '@/shared/ui/feedback/loading-state';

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
  const instructionId = useId();
  const fingerprints = useRef<HTMLDetailsElement>(null);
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

  const pin = view?.pin;
  useEffect(() => {
    if (pin === 'changed' && fingerprints.current) fingerprints.current.open = true;
  }, [pin]);

  const failure = error ? <p className="chat-identity-error" role="alert">{describe(error)}</p> : null;

  return (
    <AppDialog
      isOpen
      icon={<LockKeyhole size={20} aria-hidden="true" />}
      title={t('securityTitle', { name: contact.name })}
      onClose={close}
      className="chat-identity-dialog"
    >
      <div className="chat-identity-settings">
        {pin === 'changed' ? (
          <div className="chat-identity-warning" role="status">
            <ShieldAlert size={18} aria-hidden="true" />
            <div>
              <strong>{t('changed')}</strong>
              <p>{t('changedInstruction')}</p>
            </div>
          </div>
        ) : (
          <section className="chat-identity-card chat-identity-card--accent">
            <h3>{t('encryptionTitle')}</h3>
            <p>{t('encryptionDescription')}</p>
          </section>
        )}
        {!ready ? <p className="chat-identity-notice" role="status">{describe('private_identity_unavailable')}</p> : null}
        {ready && !view && !error ? <LoadingState variant="inline" message={t('checking')} /> : null}
        {view && !view.other ? (
          <p className="chat-identity-notice" role="status">{t('peerUnavailable')}</p>
        ) : null}
        {!view?.other && failure}
        {view && (view.other || view.own) ? (
          <details className="chat-identity-disclosure" ref={fingerprints}>
            <summary>
              <ChevronRight size={16} aria-hidden="true" />
              <span>{t('fingerprints')}</span>
              {pin === 'verified' ? (
                <span className="chat-identity-status" data-state="verified" role="status">
                  {t('verified')}
                </span>
              ) : null}
            </summary>
            <div className="chat-identity-disclosure-content">
              {view.other ? (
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
                  <h3>{t('contactFingerprint')}</h3>
                  <code className="chat-identity-value">{view.other}</code>
                  <p id={instructionId}>{t('verificationInstruction')}</p>
                  <label>
                    {t('verifiedFingerprint')}
                    <input
                      value={expected}
                      maxLength={64}
                      aria-describedby={instructionId}
                      spellCheck={false}
                      autoCapitalize="none"
                      autoComplete="off"
                      onChange={(event) => setExpected(event.target.value)}
                    />
                  </label>
                  {failure}
                  <div className="chat-identity-actions">
                    <button
                      type="submit"
                      className="ui-action-button ui-action-button--primary"
                      disabled={!ready || checking || expected.trim().length !== 64}
                      aria-busy={checking || undefined}
                    >
                      {checking ? <ProgressRing size="sm" /> : <ShieldCheck size={16} aria-hidden="true" />}
                      {t('verify')}
                    </button>
                  </div>
                </form>
              ) : null}
              {view.own ? (
                <section>
                  <header className="chat-identity-card-header">
                    <h3>
                      <Fingerprint size={17} aria-hidden="true" />
                      {t('ownFingerprint')}
                    </h3>
                    <CopyButton value={view.own} label={t('copyFingerprint')} showLabel />
                  </header>
                  <code className="chat-identity-value">{view.own}</code>
                </section>
              ) : null}
            </div>
          </details>
        ) : null}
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
  const recoveryId = useId();
  const recoverTrigger = useRef<HTMLButtonElement>(null);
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
      {view && (
        <div className="chat-identity-overview">
          <section className="chat-identity-card chat-identity-card--accent">
            <header className="chat-identity-card-header">
              <h4>
                <Monitor size={17} aria-hidden="true" />
                {t('thisDevice')}
              </h4>
              {record && (
                <span className="chat-identity-status" data-state={view.approved ? 'verified' : 'pending'} role="status">
                  {t(view.approved ? 'deviceApproved' : 'deviceUnapproved')}
                </span>
              )}
            </header>
            <code className="chat-identity-value">{view.device.fingerprint}</code>
            {record && !view.approved && <p>{t('devicePending')}</p>}
            <CopyButton value={view.device.key} label={t('copyDevice')} showLabel />
          </section>
          {record && (
            <section className="chat-identity-card">
              <h4>
                <Fingerprint size={17} aria-hidden="true" />
                {t('ownFingerprint')}
              </h4>
              <code className="chat-identity-value">{record.root}</code>
              <CopyButton value={record.root} label={t('copyFingerprint')} showLabel />
            </section>
          )}
        </div>
      )}
      <section className="chat-identity-card">
        <header className="chat-identity-card-header">
          <h4>{t('authorizedDevices')}</h4>
          <button
            type="button"
            className="ui-action-button"
            disabled={working}
            onClick={() => {
              setError(undefined);
              refresh();
            }}
          >
            <RotateCw size={15} aria-hidden="true" />
            {t('refresh')}
          </button>
        </header>
        {view && record ? (
          view.devices.length ? (
            <ul className="chat-identity-devices" role="list">
              {view.devices.map((device) => (
                <li key={device.fingerprint}>
                  <div>
                    {device.key === view.device.key && <strong>{t('thisDevice')}</strong>}
                    <code>{device.fingerprint}</code>
                  </div>
                  {view.manage && (
                    <button
                      type="button"
                      className="ui-action-button ui-action-button--danger"
                      disabled={working}
                      aria-label={t('revokeNamedDevice', { fingerprint: device.fingerprint })}
                      onClick={() => revoke(device.key)}
                    >
                      {t('revokeDevice')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : <p>{t('noAuthorizedDevices')}</p>
        ) : !error ? (
          !view && (ready || recovery.pending)
            ? <LoadingState variant="inline" message={t('checking')} />
            : <p role="status">{describe('private_identity_unavailable')}</p>
        ) : null}
      </section>
      {view && record ? (
        <>
          {view.manage && (
            <form
              className="chat-identity-card"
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
              <h4>
                <Plus size={17} aria-hidden="true" />
                {t('addDevice')}
              </h4>
              <label>
                {t('deviceKey')}
                <input
                  value={input}
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={3456}
                  onChange={(event) => {
                    setInput(event.target.value);
                    setCandidate(undefined);
                  }}
                />
              </label>
              <div className="chat-identity-actions">
                <button type="submit" disabled={working || !input.trim()} className="ui-action-button">
                  <Fingerprint size={15} aria-hidden="true" />
                  {t('inspectDevice')}
                </button>
              </div>
              {candidate && (
                <div className="chat-identity-candidate">
                  <p>{t('approveInstruction')}</p>
                  <code className="chat-identity-value">{candidate.fingerprint}</code>
                  <div className="chat-identity-actions">
                    <button
                      type="button"
                      className="ui-action-button ui-action-button--primary"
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
                </div>
              )}
            </form>
          )}
          <button
            type="button"
            ref={recoverTrigger}
            className="ui-action-button chat-identity-recover"
            aria-expanded={recover}
            aria-controls={recover ? recoveryId : undefined}
            disabled={working}
            onClick={() => setRecover(value => !value)}
          >
            <KeyRound size={16} aria-hidden="true" />
            {t('recover')}
          </button>
          {recover && (
            <div id={recoveryId} className="chat-identity-card chat-identity-recovery">
              <p role="status">
                <ShieldAlert size={17} aria-hidden="true" />
                <span>{t('recoverInstruction')}</span>
              </p>
              <div className="chat-identity-actions">
                <button
                  type="button"
                  className="ui-action-button"
                  disabled={working}
                  onClick={() => {
                    recoverTrigger.current?.focus();
                    setRecover(false);
                  }}
                >
                  {t('cancel')}
                </button>
                <button type="button" className="ui-action-button ui-action-button--danger" disabled={working} onClick={() => reset(record.version)}>
                  {t('recoverConfirm')}
                </button>
              </div>
            </div>
          )}
        </>
      ) : null}
      {(!!error || recovery.error) && <p className="chat-identity-error" role="alert">{describe(error ?? recovery.error)}</p>}
    </div>
  );
}
