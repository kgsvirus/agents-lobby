// @vitest-environment jsdom
// Chat responsive audit pins (spec 7.4 item 2, rules 2-5 of 7.2): the
// three-viewport browser audit found the existing Chat surfaces compliant, so
// these tests PIN the invariants the audit relies on - the wrapping bubble
// text, the feed's internal scroll region, the flexing composer, the wrapping
// typing line and the chat nav's internal scroller. Class assertions only; no
// layout maths in jsdom.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChatFeed } from '../src/components/ChatFeed';
import { Composer } from '../src/components/Composer';
import { MessageBubble } from '../src/components/MessageBubble';
import { ChatNav } from '../src/components/Sidebar';
import { TypingIndicator } from '../src/components/TypingIndicator';
import { TooltipProvider } from '../src/components/ui/tooltip';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const msg = (id: number, from: string, text = 'hello') => ({
  id,
  time: '2026-12-19T09:00:00.000Z',
  from,
  to: from === 'human' ? 'boss' : null,
  text,
});

describe('message bubbles (rule 4: long strings wrap, never push layout)', () => {
  it('wraps an unbroken string inside the bubble width', () => {
    const { container } = render(
      <TooltipProvider>
        <MessageBubble m={msg(1, 'boss', 'LONGUNBROKEN' + 'X'.repeat(300))} />
      </TooltipProvider>,
    );
    const bubble = container.querySelector('[data-id="1"]') as HTMLElement;
    expect(bubble.className).toContain('max-w-[78%]');
    const text = bubble.querySelector('.break-words');
    expect(text).not.toBeNull();
    expect(text!.className).toContain('max-w-full');
    expect(text!.className).toContain('whitespace-normal');
  });
});

describe('feed scroll region (rule 1: scrolls inside itself)', () => {
  it('keeps the message list in an overflow-y-auto region', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    );
    vi.stubGlobal(
      'EventSource',
      vi.fn(() => ({
        addEventListener: () => {},
        close: () => {},
      })) as unknown as typeof EventSource,
    );
    const { container } = render(
      <ChatFeed
        active
        msgs={[msg(1, 'boss', 'LONGUNBROKEN' + 'X'.repeat(300))]}
        directional={false}
        loadingOlder={false}
        hasMore={false}
        ready
        error={false}
        onRetry={() => {}}
        onLoadOlder={() => {}}
        resetKey="boss"
        footer={null}
      />,
    );
    const scroller = container.querySelector('.overflow-y-auto');
    expect(scroller).not.toBeNull();
    expect(scroller!.className).toContain('flex-1');
  });
});

describe('composer (rule 2: actions stay reachable)', () => {
  it('flexes the textarea and keeps the actions in the composer row', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    );
    const { container } = render(
      <Composer agents={[]} view={{ kind: 'boss' }} onSent={() => {}} />,
    );
    const composerRoot = container.querySelector('.border-t');
    expect(composerRoot).not.toBeNull();
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.className).toContain('flex-1');
    expect(textarea.className).toContain('resize-y');
    expect(screen.getByRole('button', { name: /send/i })).toBeTruthy();
  });
});

describe('typing line (rule 4: wraps instead of pushing layout)', () => {
  it('renders a wrapping live region', () => {
    render(<TypingIndicator entries={[{ name: 'boss', phase: 'typing' }]} />);
    const status = screen.getByRole('status');
    expect(status.className).toContain('flex-wrap');
    expect(screen.getByText(/is typing/)).toBeTruthy();
  });
});

describe('chat nav (mobile sheet: rows reachable by scrolling the container)', () => {
  it('scrolls its own list region instead of widening the page', () => {
    const agents = [
      { name: 'boss', project: 'Agents-Lobby' },
      { name: 'Mani', project: 'Agents-Lobby', role: 'developer' },
    ];
    const { container } = render(
      <ChatNav
        agents={agents}
        recents={[]}
        lastActivity={{}}
        view={{ kind: 'boss' }}
        collapsed={new Set()}
        onToggleExpand={() => {}}
        onSelect={() => {}}
      />,
    );
    const scroller = container.querySelector('.overflow-y-auto');
    expect(scroller).not.toBeNull();
    expect(scroller!.className).toContain('min-h-0');
  });
});
