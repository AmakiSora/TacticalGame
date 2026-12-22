import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Vite 8 起生产包的 CSS 由 Lightning CSS 压缩，它会重排规则内的声明：`font` 简写与会被它
// 重置的子属性（font-variant* / font-feature-settings / font-kerning 等）同在一条规则时，
// 子属性会被挪到 `font` 之前而失效。开发模式托管的是源码 CSS，只有生产包能看出来，所以
// 在这里静态拦截：这类规则须把 `font` 拆成 font-weight / font-size / line-height /
// font-family 长属性。font-size / font-weight / font-style / font-stretch / font-family
// 会被 Lightning CSS 正确合并进简写，不受影响。
const RESET_BY_FONT_SHORTHAND = /^font-(variant|feature-settings|kerning|optical-sizing|size-adjust|variation-settings|language-override)/;

interface Hit { line: number; selector: string; props: string[] }

function scan(text: string): Hit[] {
  // 抹掉注释内容但保留换行，行号不变；只取叶子规则块（声明里不含花括号）
  const source = text.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '));
  const hits: Hit[] = [];
  for (const block of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const props = block[2].split(';').map(decl => decl.split(':')[0].trim().toLowerCase()).filter(Boolean);
    const risky = props.filter(prop => RESET_BY_FONT_SHORTHAND.test(prop));
    if (props.includes('font') && risky.length > 0) {
      const line = source.slice(0, block.index).split('\n').length;
      hits.push({ line, selector: block[1].trim().replace(/\s+/g, ' '), props: risky });
    }
  }
  return hits;
}

describe('前端 CSS：font 简写与会被其重置的子属性不得同在一条规则', () => {
  it('扫描器能识别风险写法、放过安全写法', () => {
    expect(scan('.a { font: 700 14px/1 serif; font-variant-numeric: tabular-nums; }')).toHaveLength(1);
    expect(scan('@media (max-width: 720px) { .a b { font: inherit; font-feature-settings: "tnum"; } }')[0].selector).toBe('.a b');
    expect(scan('/* font: x; font-variant: y; */')).toEqual([]);
    expect(scan('.a { font: inherit; font-size: 12px; font-weight: 700; }')).toEqual([]);
    expect(scan('.a { font-weight: 700; font-size: 14px; font-variant-numeric: tabular-nums; }')).toEqual([]);
  });

  it('public/*.css 均无此类规则', () => {
    const files = readdirSync('public').filter(file => file.endsWith('.css'));
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.flatMap(file =>
      scan(readFileSync(`public/${file}`, 'utf-8')).map(hit => `${file}:${hit.line} ${hit.selector} -> ${hit.props.join(', ')}`));
    expect(offenders).toEqual([]);
  });
});
