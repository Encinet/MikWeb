'use client';

import { RotateCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';
import { Suspense, useEffect } from 'react';

import { isChatScope } from '@/modules/auth/model/auth-validation';
import { useAuth } from '@/modules/auth/model/use-auth';
import { ChatGate } from '@/modules/chat/ui/chat-gate';
import { Link } from '@/shared/i18n/navigation';

const ChatWorkspace = dynamic(() => import('./chat-workspace').then((mod) => mod.ChatWorkspace));

export function ChatPage({ appearance }: { appearance: ReactNode }) {
  const { account, isLoading, verified, refresh } = useAuth();
  const t = useTranslations('chat');
  const commonT = useTranslations('common');
  const hasChatScope = isChatScope(account?.chatScope);
  const needsChatScope = Boolean(verified && account && !hasChatScope);
  useEffect(() => {
    if (needsChatScope) void refresh().catch(() => undefined);
  }, [needsChatScope, refresh]);

  if (account && hasChatScope && verified)
    return (
      <Suspense fallback={<ChatGate state="pending" message={commonT('states.loading')} />}>
        <ChatWorkspace key={account.playerUuid} account={account} appearance={appearance} />
      </Suspense>
    );
  const signedOut = verified && !account;
  return (
    <ChatGate
      state={isLoading ? 'pending' : signedOut ? 'signed-out' : 'error'}
      message={
        isLoading
          ? t('status.authorizing')
          : signedOut
            ? undefined
            : t('errors.auth_upstream_unavailable')
      }
    >
      {!isLoading ? (
        signedOut ? (
          <Link href="/login" className="ui-action-button ui-action-button--primary">
            {commonT('actions.login')}
          </Link>
        ) : (
          <button
            type="button"
            className="ui-action-button ui-action-button--primary"
            onClick={() => void refresh().catch(() => undefined)}
          >
            <RotateCw size={15} aria-hidden="true" />
            {commonT('actions.retry')}
          </button>
        )
      ) : null}
    </ChatGate>
  );
}
