'use client';

import { useTranslations } from 'next-intl';
import type { RefObject } from 'react';
import { useId, useRef } from 'react';
import type { ChatDestination } from '@/modules/chat/model/chat-destination';
import type { ChatPresenceStatus } from '@/modules/chat/model/chat-presence';
import type { ChatPeer } from '@/modules/chat/model/chat-protocol';
import { ChatPanel, ChatPanelSearch } from '@/modules/chat/ui/chat-panel';
import { ChatPlayerList } from '@/modules/chat/ui/navigation/chat-player-list';

export function ChatPlayerPicker({
  id,
  open,
  inputRef,
  title,
  query,
  onQueryChange,
  players,
  presenceStatus,
  owner,
  onChoose,
  onClose,
}: {
  id: string;
  open: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  title: string;
  query: string;
  onQueryChange: (query: string) => void;
  players: ChatPeer[];
  presenceStatus: ChatPresenceStatus;
  owner: string;
  onChoose: (destination: ChatDestination) => void;
  onClose: () => void;
}) {
  const t = useTranslations('chat');
  const summaryId = useId();
  const list = useRef<HTMLDivElement>(null);
  const needle = query.trim().toLowerCase();
  const filtered =
    presenceStatus === 'ready'
      ? players.filter((player) => player.name.toLowerCase().includes(needle))
      : [];
  const firstRecipient = filtered.find((player) => player.playerUuid !== owner);

  return (
    <ChatPanel id={id} open={open} inputRef={inputRef} title={title} onClose={onClose}>
      <ChatPanelSearch
        inputRef={inputRef}
        label={t('search')}
        placeholder={t('search')}
        query={query}
        onChange={(value) => {
          onQueryChange(value);
          if (list.current) list.current.scrollTop = 0;
        }}
        onSubmit={() => {
          if (firstRecipient)
            onChoose({
              channel: 'private',
              targetUuid: firstRecipient.playerUuid,
              name: firstRecipient.name,
            });
        }}
        maxLength={64}
        describedBy={filtered.length ? summaryId : undefined}
        enterKeyHint="go"
      />
      <div className="chat-panel-summary" id={summaryId} role="status">
        {filtered.length ? t('onlinePlayers', { count: filtered.length }) : null}
      </div>
      <div ref={list} className="chat-panel-results">
        <ChatPlayerList
          players={filtered}
          owner={owner}
          onChoose={onChoose}
          emptyText={t(
            presenceStatus !== 'ready'
              ? `presence.${presenceStatus}`
              : needle ? 'noPlayersFound' : 'nobodyOnline',
          )}
          loading={presenceStatus === 'loading'}
        />
      </div>
    </ChatPanel>
  );
}
