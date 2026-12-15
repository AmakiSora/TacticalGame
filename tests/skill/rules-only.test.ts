import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const PLAY_FILES = [
  'skill/SKILL.md',
  'skill/sequential.md',
  'skill/standard.md',
  'skill/annihilation.md',
  'skill/simultaneous.md',
  'skill/simultaneous-hq.md',
  'skill/royale.md',
  'skill/fog.md',
] as const;

// 策略层标记：出现任一即视为决策教学回流。
const STRATEGY_PHRASES = [
  '## Decision order',
  '## Decision layer',
  '## Decision entry',
  "Follow that file's numbered decision order",
  'Unless the user asks for a different style',
  'Lethal shots first',
  'Lock every shot you can',
  'Keep contingency moves on other units',
  'Price information first',
  'Zone denial',
  'Prefer HQ pressure',
  'map control — not HQ sniping',
  'pure kiting cannot win',
  'Do not walk melee units into the open',
  'Eliminating a weak neighbor can feed a stronger third party',
  'never bank a game-deciding trade',
  'plan on the low roll',
  'predictably shell',
  'Build early',
  'no useful legal action remains',
  'Brief rationale, then the matching endpoint',
  'Sweeps clumped enemies',
  'anti-kite tool',
  'count it before you choose the opening deploy',
  'before prioritizing score levers',
  'Spend supplies when AP and legal deploy hexes exist',
  'do not farm phantom point score',
  'Keep supports adjacent to the line',
  'Commit early when your plan is set',
  'You are not stacking your whole army',
  'do not hold the table hostage',
  'plan several action points ahead',
  'evacuate-soon preview',
  'is worth contesting',
  'first action must be',
  'the reinforcement plan',
  'map is built around',
  'worth far more than',
  'Securing kills beats chip damage',
] as const;

// 规则锚点：删掉任何一个都说明误伤了机制、合法性或保密口径。
const RULE_ANCHORS: Record<string, string[]> = {
  'skill/SKILL.md': [
    '## Adjudication score',
    '## Action points',
    '## Canonical fetch',
    '## Manual Turn Loop',
    '## Decision autonomy',
    '## Player token (mandatory)',
    '## API',
  ],
  'skill/sequential.md': ['## Turn checklist', '## Pre-action checks', '## Shared sequential rules'],
  'skill/simultaneous.md': [
    '## Planning checklist',
    '## Pre-commit sanity pass',
    '## Hard rules (differ from sequential modes)',
    '## The round loop',
  ],
  'skill/standard.md': ['## Headquarters layer'],
  'skill/annihilation.md': ['## Artillery — read config, then live state', '## Pre-action checks'],
  'skill/royale.md': ['## Artillery — read config, then live state', '## Narrow-road map'],
  'skill/fog.md': [
    '## Common mistakes',
    '## Event disclosure and cursors',
    '## Public information boundary',
    '## Endgame reveal',
  ],
  'skill/simultaneous-hq.md': ['## Map specifics', '## Using the shared skeleton in this variant'],
};

describe('play skill is a rules-only layer', () => {
  it('contains no decision-priority sections or strategy instructions', async () => {
    for (const path of PLAY_FILES) {
      const text = await readFile(path, 'utf8');
      for (const phrase of STRATEGY_PHRASES) {
        expect(text, `${path} must not contain "${phrase}"`).not.toContain(phrase);
      }
    }
  });

  it('keeps rules, legality checks and information boundaries', async () => {
    for (const [path, anchors] of Object.entries(RULE_ANCHORS)) {
      const text = await readFile(path, 'utf8');
      for (const anchor of anchors) {
        expect(text, `${path} must keep "${anchor}"`).toContain(anchor);
      }
    }
  });

  it('states decision autonomy and leaves turn timing to the agent', async () => {
    const [skill, sequential, simultaneous] = await Promise.all([
      readFile('skill/SKILL.md', 'utf8'),
      readFile('skill/sequential.md', 'utf8'),
      readFile('skill/simultaneous.md', 'utf8'),
    ]);

    expect(skill).toContain('## Decision autonomy');
    expect(skill).toContain('It does not rank actions, targets, timings or strategies');
    expect(skill).toContain('Any legal action is permissible');
    expect(sequential).toContain('/end-turn` is legal at any point while it is your turn; unused AP does not');
    expect(simultaneous).toContain('A plan may be committed at any queue length, including empty');
    expect(simultaneous).toContain('which actions to queue is your decision');
  });

  it('keeps rule facts that the removed strategy sections carried', async () => {
    const [skill, sequential, simultaneous, annihilation, royale, fog] = await Promise.all([
      readFile('skill/SKILL.md', 'utf8'),
      readFile('skill/sequential.md', 'utf8'),
      readFile('skill/simultaneous.md', 'utf8'),
      readFile('skill/annihilation.md', 'utf8'),
      readFile('skill/royale.md', 'utf8'),
      readFile('skill/fog.md', 'utf8'),
    ]);

    expect(skill).toContain('Headquarters damage already dealt');
    expect(skill).toContain('Eligibility is recomputed every round');
    expect(sequential).toContain('controlPointFlowRatio');
    expect(sequential).toContain('Non-lethal damage scores');
    expect(sequential).toContain('Eliminated seats are no longer active');
    expect(sequential).toContain('pays from your next turn onward.');
    expect(simultaneous).toContain('previous_action_failed');
    expect(simultaneous).toContain('destination_conflict');
    expect(simultaneous).toContain('phase === "active"');
    expect(annihilation).toContain('minimumSafeRadius');
    expect(annihilation).toContain('warningCells');
    expect(annihilation).toContain('exactly one round away');
    expect(royale).toContain('zero starting units');
    expect(royale).toContain('army-wipe eliminated');
    expect(royale).toContain('`14 − R`');
    expect(royale).toContain('holds at 1 from round 10');
    expect(fog).toContain('fog.lastSeen');
    expect(fog).toContain('viewer-scoped');
  });
});
