// Workflow 1:1 - the transition matrix is data. One typed table holds the
// profile per item type, the allowed transitions per (phase, type), the owning
// role per stage and the evidence a transition requires. Nothing else may
// hard-code a transition.
import { describe, expect, it } from 'vitest';
import {
  IMPLEMENTING_ROLES,
  PROFILES,
  TASK_PROFILE_PENDING_T6,
  allowedTransitions,
  handoffPairs,
  ownerRoleFor,
  profileFor,
  refusalFor,
  stageEvidence,
  stageTable,
} from '../src/modules/tasks/domain/stage-matrix.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('stage matrix', () => {
  it('marks the interim profile explicitly and resolves a profile from an item type', () => {
    // TEMPORARY (plan T6): tasks have no type yet, so the gate uses this one.
    expect(TASK_PROFILE_PENDING_T6).toBe('code');
    // The table already resolves the real profile from the item type.
    expect(profileFor('research')).toBe('docs');
    expect(profileFor('deploy')).toBe('ops');
  });

  it('maps every known item type to a profile and never guesses an unknown one', () => {
    expect(PROFILES).toMatchObject({
      feature: 'code',
      bug: 'code',
      chore: 'code',
      research: 'docs',
      docs: 'docs',
      planning: 'docs',
      ops: 'ops',
      deploy: 'ops',
    });
    expect(profileFor('feature')).toBe('code');
    expect(profileFor('research')).toBe('docs');
    expect(profileFor('deploy')).toBe('ops');
    // An unknown type is refused, never defaulted.
    expect(profileFor('mystery')).toBeNull();
    expect(allowedTransitions(null, 4, 'To do', 'On-going')).toBe(false);
    expect(refusalFor(null, 4, 'To do', 'On-going')).toBe('stage_not_allowed');
  });

  it('code allows the declared walk and refuses a skip', () => {
    expect(allowedTransitions('code', 4, 'To do', 'On-going')).toBe(true);
    expect(allowedTransitions('code', 4, 'On-going', 'Ready for testing')).toBe(true);
    expect(allowedTransitions('code', 4, 'Ready for testing', 'Testing')).toBe(true);
    expect(allowedTransitions('code', 4, 'Testing', 'For approval')).toBe(true);
    expect(allowedTransitions('code', 4, 'For approval', 'Done')).toBe(true);

    // A forward jump past a declared stage is a skip, with its own code.
    expect(allowedTransitions('code', 4, 'To do', 'For approval')).toBe(false);
    expect(refusalFor('code', 4, 'To do', 'For approval')).toBe('stage_skipped');
    expect(allowedTransitions('code', 4, 'On-going', 'For approval')).toBe(false);
    expect(refusalFor('code', 4, 'On-going', 'For approval')).toBe('stage_skipped');
    expect(allowedTransitions('code', 4, 'On-going', 'Testing')).toBe(false);
    expect(refusalFor('code', 4, 'On-going', 'Testing')).toBe('stage_skipped');
  });

  it('code declares the two backward forms: a rejection and a failed test', () => {
    expect(allowedTransitions('code', 4, 'For approval', 'On-going')).toBe(true);
    expect(allowedTransitions('code', 4, 'Testing', 'On-going')).toBe(true);
    // An arbitrary backward move is not declared at all.
    expect(allowedTransitions('code', 4, 'Testing', 'Ready for testing')).toBe(false);
    expect(refusalFor('code', 4, 'Testing', 'Ready for testing')).toBe('stage_not_allowed');
    // Done can be reopened to On-going (the existing reopen flow), but no other
    // exit from Done is declared.
    expect(refusalFor('code', 4, 'Done', 'On-going')).toBeNull();
    expect(refusalFor('code', 4, 'Done', 'Testing')).toBe('stage_not_allowed');
  });

  it('docs refuses the testing stages entirely', () => {
    expect(allowedTransitions('docs', 4, 'To do', 'On-going')).toBe(true);
    expect(allowedTransitions('docs', 4, 'On-going', 'For approval')).toBe(true);
    expect(allowedTransitions('docs', 4, 'For approval', 'Done')).toBe(true);
    // Not "skipped": these stages do not exist for the profile.
    expect(allowedTransitions('docs', 4, 'On-going', 'Ready for testing')).toBe(false);
    expect(refusalFor('docs', 4, 'On-going', 'Ready for testing')).toBe('stage_not_allowed');
    expect(refusalFor('docs', 4, 'To do', 'Testing')).toBe('stage_not_allowed');
  });

  it('ops allows the full walk', () => {
    const walk: Array<[string, string]> = [
      ['To do', 'On-going'],
      ['On-going', 'Ready for testing'],
      ['Ready for testing', 'Testing'],
      ['Testing', 'For approval'],
      ['For approval', 'Done'],
    ];
    for (const [from, to] of walk) {
      expect(allowedTransitions('ops', 6, from as never, to as never)).toBe(true);
      expect(refusalFor('ops', 6, from as never, to as never)).toBeNull();
    }
  });

  it('same-status moves are never refused by the matrix', () => {
    expect(allowedTransitions('code', 4, 'On-going', 'On-going')).toBe(true);
    expect(refusalFor('code', 4, 'On-going', 'On-going')).toBeNull();
  });

  it('names the implementing role per profile', () => {
    expect(IMPLEMENTING_ROLES).toEqual({
      code: 'developer',
      docs: 'product-architect',
      ops: 'devops-maintainer',
    });
  });

  it('names the owning role per stage and no owner where the stage has none', () => {
    expect(ownerRoleFor('code', 'Ready for testing')).toBe('qa-reviewer');
    expect(ownerRoleFor('code', 'Testing')).toBe('qa-reviewer');
    expect(ownerRoleFor('code', 'On-going')).toBeNull();
    expect(ownerRoleFor('code', 'For approval')).toBeNull();
    expect(ownerRoleFor('docs', 'For approval')).toBeNull();
  });

  it('declares the evidence each transition requires', () => {
    expect(stageEvidence('code', 'On-going', 'Ready for testing')).toEqual([
      'implementation_ref',
      'verification_output',
    ]);
    expect(stageEvidence('code', 'Testing', 'For approval')).toEqual(['verdict']);
    expect(stageEvidence('code', 'Testing', 'On-going')).toEqual(['verdict']);
    expect(stageEvidence('ops', 'On-going', 'Ready for testing')).toEqual([
      'implementation_ref',
      'deploy_evidence',
    ]);
    expect(stageEvidence('code', 'For approval', 'Done')).toEqual(['approval']);
    expect(stageEvidence('code', 'To do', 'On-going')).toEqual([]);
  });

  it('derives every handoff pair from the matrix and the allowlist permits each direction', () => {
    const implementers = [...new Set(Object.values(IMPLEMENTING_ROLES))];
    expect(implementers).toEqual(
      expect.arrayContaining(['developer', 'product-architect', 'devops-maintainer']),
    );

    const pairs = handoffPairs();
    for (const implementer of implementers) {
      // Both directions for every derived implementer, with QA and the scrum-master.
      for (const counterpart of ['qa-reviewer', 'scrum-master'] as const) {
        expect(pairs, `${implementer} -> ${counterpart}`).toContainEqual([implementer, counterpart]);
        expect(pairs, `${counterpart} -> ${implementer}`).toContainEqual([counterpart, implementer]);
      }
    }
    // QA owns Ready for testing/Testing; the unschedule to To do must be able to prompt the scrum-master.
    expect(pairs).toContainEqual(['qa-reviewer', 'scrum-master']);

    const root = join(process.cwd(), 'config');
    // The live file is machine-local and gitignored; a fresh checkout has the example.
    const file = [
      `${root}/peer-to-peer-allowlist.json`,
      `${root}/peer-to-peer-allowlist.example.json`,
    ].find((candidate) => {
      try {
        readFileSync(candidate, 'utf8');
        return true;
      } catch {
        return false;
      }
    });
    expect(file).toBeDefined();
    const allowlist = JSON.parse(readFileSync(file!, 'utf8')) as Record<string, string[]>;
    // No hand-declared pair list: iterate the derived set against the policy.
    for (const [from, to] of pairs) {
      expect(allowlist[from] ?? [], `${from} -> ${to}`).toContain(to);
    }
  });

  it('exports one table entry per (type, phase) for meta', () => {
    const table = stageTable();
    // 8 types x 8 phases, each carrying profile + transitions with owner/evidence.
    expect(table).toHaveLength(Object.keys(PROFILES).length * 8);
    const codeEntry = table.find((entry) => entry.type === 'feature' && entry.phase === 4);
    expect(codeEntry).toMatchObject({ type: 'feature', profile: 'code', phase: 4 });
    expect(codeEntry?.transitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: 'On-going',
          to: 'Ready for testing',
          ownerRole: 'qa-reviewer',
          evidence: ['implementation_ref', 'verification_output'],
        }),
      ]),
    );
    // A phase the profile declares nothing for still exports its stages: the
    // phase is part of the key so a later narrowing is data, not code.
    expect(table.filter((entry) => entry.profile === 'docs' && entry.phase === 7)).toHaveLength(3);
  });
});
