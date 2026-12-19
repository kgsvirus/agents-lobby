'use client';

// Reusable floating conversation launcher: a round button pinned bottom-right
// that opens an overlay chat panel. The caller enables it per module and names
// the conversation; Projects and Metrics enable it (for the boss conversation).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquare, X } from 'lucide-react';
import type { Agent, View } from '../lib/api';
import { typingInView } from '../lib/typing';
import { useMessages, viewKey } from '../hooks/useMessages';
import { ChatFeed } from './ChatFeed';
import { Composer } from './Composer';
import { TypingIndicator } from './TypingIndicator';

export interface FloatingChatLauncherProps {
  /** The module currently visible (Rail's module id). */
  module: string;
  /** Modules that mount this launcher; other modules render nothing. */
  enabledModules: readonly string[];
  /** The conversation the overlay is bound to (boss by default). */
  conversation?: View;
  agents: Agent[];
  /** Accessible name for the launcher and the dialog. */
  label?: string;
}

// Inner component so the useMessages hook only runs when the launcher is
// enabled for the current module (chat/office mount no second stream).
function FloatingChat({
  conversation,
  agents,
  label,
}: {
  conversation: View;
  agents: Agent[];
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const lastSeenBossId = useRef<number | null>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const conversationKind = conversation.kind;
  const conversationName = 'name' in conversation ? conversation.name : '';
  const view = useMemo<View>(() => {
    if (conversationKind === 'boss') return { kind: 'boss' };
    if (conversationKind === 'all') return { kind: 'all' };
    if (conversationKind === 'agent') return { kind: 'agent', name: conversationName };
    return { kind: 'project', name: conversationName };
  }, [conversationKind, conversationName]);

  const { feed, failed, retry, loadOlder, typing } = useMessages(view, agents);
  const typingEntries = typingInView(typing, view, agents);
  const latestBossId = feed.messages.reduce(
    (max, message) => (message.from === 'boss' && message.id > max ? message.id : max),
    0,
  );

  // Derive the unread badge client-side: messages from the boss that arrive
  // while the panel is closed. The initial page establishes the baseline;
  // opening clears the badge and while open there is never a badge.
  useEffect(() => {
    if (!feed.ready) return;
    if (lastSeenBossId.current === null) {
      lastSeenBossId.current = latestBossId;
      return;
    }
    if (open) {
      lastSeenBossId.current = Math.max(lastSeenBossId.current, latestBossId);
      setUnread(0);
      return;
    }
    if (latestBossId > lastSeenBossId.current) {
      const previous = lastSeenBossId.current;
      const fresh = feed.messages.filter(
        (message) => message.from === 'boss' && message.id > previous,
      ).length;
      lastSeenBossId.current = latestBossId;
      if (fresh > 0) setUnread((count) => count + fresh);
    }
  }, [feed.messages, feed.ready, open, latestBossId]);

  const close = useCallback(() => {
    setOpen(false);
    setUnread(0);
    launcherRef.current?.focus();
  }, []);

  useEffect(() => {
    if (open) composerRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  return (
    <>
      <button
        ref={launcherRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        title={label}
        onClick={() => {
          if (open) close();
          else {
            setOpen(true);
            setUnread(0);
          }
        }}
        className="fixed right-4 bottom-4 z-50 grid size-11 cursor-pointer place-items-center rounded-full bg-blue-700 text-white shadow-lg transition-colors hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
      >
        <MessageSquare size={18} aria-hidden="true" />
        {!open && unread > 0 && (
          <span
            aria-label={`${unread} unread message${unread === 1 ? '' : 's'} from Boss`}
            className="absolute -top-1 -right-1 grid h-4 min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[10px] leading-none font-semibold text-white"
          >
            {unread}
          </span>
        )}
      </button>

      {open && (
        <section
          role="dialog"
          aria-label={`${label} panel`}
          className="fixed right-4 bottom-20 z-50 flex h-[min(32rem,calc(100dvh-7rem))] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
        >
          <header className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
            <h2 className="text-sm font-semibold text-foreground">Boss</h2>
            <button
              type="button"
              aria-label="Close chat"
              onClick={close}
              className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
            >
              <X size={15} aria-hidden="true" />
            </button>
          </header>
          <div className="flex min-h-0 flex-1 flex-col">
            <ChatFeed
              active={open}
              msgs={feed.messages}
              directional={view.kind !== 'boss'}
              loadingOlder={feed.loadingOlder}
              hasMore={feed.hasMore}
              ready={feed.ready}
              error={failed}
              onRetry={retry}
              onLoadOlder={loadOlder}
              resetKey={viewKey(view)}
              footer={
                typingEntries.length > 0 ? <TypingIndicator entries={typingEntries} /> : null
              }
            />
            <Composer
              key={viewKey(view)}
              agents={agents}
              view={view}
              textareaRef={composerRef}
              showTarget={false}
              onSent={() => {}}
            />
          </div>
        </section>
      )}
    </>
  );
}

export function FloatingChatLauncher({
  module,
  enabledModules,
  conversation = { kind: 'boss' },
  agents,
  label = 'Chat with Boss',
}: FloatingChatLauncherProps) {
  if (!enabledModules.includes(module)) return null;
  return <FloatingChat conversation={conversation} agents={agents} label={label} />;
}
