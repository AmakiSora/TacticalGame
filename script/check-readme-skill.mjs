#!/usr/bin/env node
/**
 * README / skill/ 规则漂移防护（轻量门禁）。
 *
 * README 只保留 skill/ 入口链接与一句摘要，规则细则的唯一规范源是 skill/（接口与地图字段
 * 细则在 docs/）。本检查拦截三类回流：
 *   1. README 里的本地链接失效，或缺少模式入口 / 共享骨架的 skill 链接；
 *   2. 规则专属字段、数值档位或投影口径被重新写进 README；
 *   3. 摘要小节里出现无链接条目、多句复述，或与 skill 文件大段逐字重合。
 *
 * 用法：node script/check-readme-skill.mjs（npm run check-readme）
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** README 中只允许「链接 + 一句摘要」的 skill 引用小节。 */
export const SUMMARY_SECTIONS = ['## 核心规则', '## 单位', '### 迷雾局观战与回放'];

/** README 必须链接到的 skill 入口与共享骨架。 */
export const REQUIRED_SKILL_LINKS = [
  'skill/SKILL.md',
  'skill/standard.md',
  'skill/annihilation.md',
  'skill/simultaneous-hq.md',
  'skill/royale.md',
  'skill/fog.md',
  'skill/sequential.md',
  'skill/simultaneous.md',
];

/** 应只在 skill/ docs/ 维护的规则细节。 */
const FORBIDDEN_PATTERNS = [
  { re: /\bkomi\b|komi\.supplies|balance\.komi|金币口径/, why: '先手贴目/收入细则' },
  { re: /actionsPerTurn|actionsUsed|damageVarianceRange|minimumDamage|healVarianceRange/, why: '行动点或战斗数值字段' },
  { re: /config\.units|headquartersSpec|adjudication\.scores|controlPointFlowRatio|maxTurns/, why: '单位/裁决/地图配置字段' },
  { re: /stateVersion|lastEventSeq|players\[\]\.stats|viewerVision/, why: '状态投影字段' },
  { re: /fog\.(?:visibleCells|lastSeen|revealed)/, why: '迷雾状态字段' },
  { re: /spectatorToken|invalid_spectator_token|X-Player-Token|X-Host-Token|X-Spectator-Token/, why: '令牌/错误码头' },
  { re: /观者序号|公开安全视角|按\s*\**单位激活|先手第一回合不结算收入/, why: '规则或投影口径' },
  { re: /\d+\s*血|\d+\s*点补给|4\/3\/2\/2\/1/, why: '逐图数值或默认视野档位' },
];

/** 与 skill 文件逐字重合的窗口长度（去空白后）。 */
const OVERLAP_WINDOW = 24;

function normalize(text) {
  return text.replace(/\r\n/g, '\n');
}

function compact(text) {
  return text.replace(/\s+/g, '');
}

/** 取某个标题到下一个同级/更高级标题之间的正文；找不到返回 null。 */
function sectionBody(markdown, heading) {
  const lines = markdown.split('\n');
  const index = lines.findIndex(line => line.trim() === heading);
  if (index < 0) return null;
  const level = heading.match(/^#+/)[0].length;
  const body = [];
  for (let i = index + 1; i < lines.length; i += 1) {
    const match = lines[i].match(/^(#{1,6})\s/);
    if (match && match[1].length <= level) break;
    body.push(lines[i]);
  }
  return body.join('\n');
}

function loadSkillTexts(root) {
  const dir = path.join(root, 'skill');
  const files = readdirSync(dir).filter(name => name.endsWith('.md')).sort();
  return files.map(name => ({
    name: `skill/${name}`,
    text: compact(normalize(readFileSync(path.join(dir, name), 'utf8'))),
  }));
}

function findOverlap(sectionText, skillTexts) {
  const text = compact(sectionText);
  if (text.length < OVERLAP_WINDOW) return null;
  const windows = new Set();
  for (let i = 0; i + OVERLAP_WINDOW <= text.length; i += 1) {
    windows.add(text.slice(i, i + OVERLAP_WINDOW));
  }
  for (const skill of skillTexts) {
    for (const chunk of windows) {
      if (skill.text.includes(chunk)) return { file: skill.name, chunk };
    }
  }
  return null;
}

export function auditReadme(markdown, { root = ROOT, skillTexts = null } = {}) {
  const errors = [];
  const text = normalize(markdown);
  const lines = text.split('\n');
  const targets = new Set();

  // 1. 所有本地 Markdown 链接必须可解析。
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const raw = match[1];
    if (/^(?:https?:|mailto:|#)/.test(raw)) continue;
    const target = raw.split('#')[0];
    if (!target) continue;
    targets.add(target);
    if (!existsSync(path.resolve(root, target))) {
      errors.push(`README 链接目标不存在：${raw}`);
    }
  }

  // 2. 模式路由所需的 skill 入口与骨架必须都有链接。
  for (const required of REQUIRED_SKILL_LINKS) {
    if (!targets.has(required)) errors.push(`README 缺少 skill 链接：${required}`);
  }

  // 3. 规则细节字段/数值/口径不得回流到 README。
  lines.forEach((line, index) => {
    for (const { re, why } of FORBIDDEN_PATTERNS) {
      const match = line.match(re);
      if (match) {
        errors.push(`README:${index + 1} 复写了${why}（${match[0]}），细则请指向 skill/ 或 docs/`);
      }
    }
  });

  // 4. 摘要小节：每条须带链接、至多一句摘要、不得与 skill 大段逐字重合。
  const normalizedSkills = skillTexts ?? loadSkillTexts(root);
  for (const heading of SUMMARY_SECTIONS) {
    const body = sectionBody(text, heading);
    if (body === null) {
      errors.push(`README 缺少摘要小节：${heading}`);
      continue;
    }
    const bodyLines = body.split('\n');
    let linked = false;
    bodyLines.forEach((line, index) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      if (trimmed.startsWith('|')) {
        if (/^\|[\s:|-]+\|$/.test(trimmed)) return;
        if (/^\|[\s:|-]+\|$/.test((bodyLines[index + 1] ?? '').trim())) return; // 表头
      }
      const hasLink = /\[[^\]]*\]\([^)]+\)/.test(trimmed);
      if (!hasLink) errors.push(`${heading} 条目缺少链接：${trimmed.slice(0, 60)}`);
      else linked = true;
      if ((trimmed.match(/。/g) ?? []).length > 1) {
        errors.push(`${heading} 条目超过一句摘要：${trimmed.slice(0, 60)}`);
      }
    });
    if (!linked) errors.push(`${heading} 未包含任何链接`);
    const overlap = findOverlap(body, normalizedSkills);
    if (overlap) {
      errors.push(`${heading} 与 ${overlap.file} 存在逐字重合：${overlap.chunk}`);
    }
  }

  return errors;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const readmePath = path.join(ROOT, 'README.md');
  const errors = auditReadme(readFileSync(readmePath, 'utf8'), { root: ROOT });
  if (errors.length > 0) {
    console.error(`README 与 skill/ 漂移检查失败（${errors.length} 项）：`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exitCode = 1;
  } else {
    console.log('README 与 skill/ 漂移检查通过：摘要小节仅含入口链接与一句摘要。');
  }
}
