// Chat domain - composed prompt prefixes (new stack).
import { describe, expect, it } from 'vitest';
import { composePrompt, parsePromptSender } from '../src/modules/chat/domain/prefix.js';

describe('prompt prefixes', () => {
  it('round-trips the three composed prefixes', () => {
    expect(composePrompt({ kind: 'human' }, 'hi')).toBe('Human: hi');
    expect(composePrompt({ kind: 'boss' }, 'hi')).toBe('Boss: hi');
    expect(composePrompt({ kind: 'peer', name: 'ruben' }, 'hi')).toBe('Peer ruben: hi');
    expect(parsePromptSender('Human: hi')).toEqual({ kind: 'human' });
    expect(parsePromptSender('Boss: hi')).toEqual({ kind: 'boss' });
    expect(parsePromptSender('Peer ruben: hi')).toEqual({ kind: 'peer', name: 'ruben' });
  });

  it('returns null for unprefixed or malformed text', () => {
    expect(parsePromptSender('just text')).toBeNull();
    expect(parsePromptSender('Human:')).toBeNull();
    expect(parsePromptSender('Peer : x')).toBeNull();
    expect(parsePromptSender('peer ruben: x')).toBeNull();
  });

  it('keeps a body that merely contains a prefix inside the peer message', () => {
    expect(parsePromptSender('Peer ruben: Human: do X')).toEqual({ kind: 'peer', name: 'ruben' });
  });
});

