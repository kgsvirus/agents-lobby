// @vitest-environment jsdom
// Shell responsive audit pins (spec 7.2 rules 2, 3 and 5 for the audited
// surfaces 7.4 items 1, 5 and 6): the three-viewport browser audit found the
// existing implementation compliant, so these tests PIN the invariants the
// audit relies on - the dialog scroll region, the truncating rows that keep
// actions on-screen, the 36px rail touch targets and the wrapping offline
// banner. Class assertions only; no layout maths in jsdom.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AddProjectDialog } from '../src/components/AddProjectDialog';
import { OfflineBanner } from '../src/components/OfflineBanner';
import { Rail } from '../src/components/Rail';
import { SettingsDialog } from '../src/components/SettingsDialog';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const stubSettings = (): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/settings/tags') return jsonResponse(200, [{ id: 1, name: 'api' }]);
      if (url === '/api/settings/roles') {
        return jsonResponse(200, [{ role: 'developer', capabilities: ['read', 'move'] }]);
      }
      if (url === '/api/projects') {
        return jsonResponse(200, [{ id: 1, name: 'TaskFlow', path: 'C:/x/TaskFlow' }]);
      }
      if (url === '/api/projects/available') {
        return jsonResponse(200, [{ name: 'Next', path: 'C:/x/projects/Next' }]);
      }
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    }),
  );
};

describe('rail touch targets (rule 5)', () => {
  it('keeps the 36px module buttons and labels every module', () => {
    render(<Rail module="chat" onModule={() => {}} theme="dark" onTheme={() => {}} />);
    for (const name of ['Metrics', 'Chat room', 'Projects', 'Office']) {
      const button = screen.getByRole('button', { name });
      expect(button.className).toContain('size-9');
    }
  });
});

describe('dialog scroll region (rule 3)', () => {
  it('bounds the settings dialog content with an internal vertical scroll', async () => {
    stubSettings();
    render(
      <SettingsDialog open section="roles" onOpenChange={() => {}} />,
    );
    const content = await vi.waitFor(() => {
      const el = document.querySelector('[data-slot="dialog-content"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(content.className).toContain('max-h-[85vh]');
    expect(content.className).toContain('overflow-y-auto');
  });

  it('bounds the add-project dialog content with an internal vertical scroll', async () => {
    stubSettings();
    render(<AddProjectDialog open onOpenChange={() => {}} onChanged={() => {}} counts={{}} />);
    const content = await vi.waitFor(() => {
      const el = document.querySelector('[data-slot="dialog-content"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(content.className).toContain('max-h-[85vh]');
    expect(content.className).toContain('overflow-y-auto');
  });
});

describe('narrow-width rows (rule 4: truncate instead of pushing layout)', () => {
  it('truncates the add-project row text so the row action stays on-screen', async () => {
    stubSettings();
    render(<AddProjectDialog open onOpenChange={() => {}} onChanged={() => {}} counts={{}} />);
    await vi.waitFor(() => expect(screen.getByText('Next')).toBeTruthy());
    const row = screen.getByText('Next').closest('li');
    expect(row?.className).toContain('flex items-center gap-2');
    const textColumn = row?.querySelector('div');
    expect(textColumn?.className).toContain('min-w-0 flex-1');
    expect(textColumn?.querySelector('p.truncate')).not.toBeNull();
  });
});

describe('offline banner (rule 4: wraps instead of pushing layout)', () => {
  it('wraps its content and keeps the retry reachable without a fixed width', () => {
    render(<OfflineBanner onRetry={() => {}} />);
    const banner = screen.getByRole('status');
    expect(banner.className).toContain('flex-wrap');
    expect(banner.className).not.toMatch(/\bw-\[\d/);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
