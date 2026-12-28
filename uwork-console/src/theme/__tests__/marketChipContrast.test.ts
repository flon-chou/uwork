// F-01 对比度回归（11px 状态/标签 chip）：market.css 的 --mk-* 是 AntD cssVar（--ant-*）的单源别名，
// 测试从 theme.getDesignToken 实派生解析映射值，确保浅/暗均 ≥4.5（AA 不降）；不在此处维护第二套色值。

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {theme} from 'antd';
import {describe, expect, it} from 'vitest';
import {buildThemeConfig} from '../tokens';

const css = readFileSync(path.resolve(process.cwd(), 'src/theme/market.css'), 'utf8');

/** 与 AntD cssinjs token2CSSVar 同规则（camelCase → kebab-case），由派生 token 生成 CSS 变量名。 */
function toCssVarName(key: string): string {
  const kebab = key
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z0-9]+)/g, '$1-$2')
    .replace(/([a-z])([A-Z0-9])/g, '$1-$2')
    .toLowerCase();
  return `--ant-${kebab}`;
}

function tokenVars(dark: boolean): Record<string, string> {
  const derived = theme.getDesignToken(buildThemeConfig(dark)) as unknown as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(derived)
      .filter(([, value]) => typeof value === 'string' || typeof value === 'number')
      .map(([key, value]) => [toCssVarName(key), String(value)]),
  );
}

function mapping(): Record<string, string> {
  const blockMatch = css.match(/\.uwork-console\s*\{([^}]*)\}/);
  if (!blockMatch) throw new Error('缺少 .uwork-console 变量块');
  const table: Record<string, string> = {};
  for (const match of blockMatch[1].matchAll(/--(mk-[a-z-]+):\s*([^;]+);/g)) {
    table[match[1]] = match[2].trim();
  }
  return table;
}

/** 允许保留在 --mk-* 的字面量（零主题感知的版式/动效常量）。 */
const LITERAL_ALLOWED = new Set(['mk-gap', 'mk-ease', 'mk-t-fast']);

function resolve(name: string, vars: Record<string, string>): string {
  const value = mapping()[name];
  if (!value) throw new Error(`缺少变量：--${name}`);
  const ref = value.match(/^var\((--[a-z0-9-]+)\)$/);
  if (!ref) {
    if (LITERAL_ALLOWED.has(name)) return value;
    throw new Error(`--${name} 不是 AntD cssVar 映射：${value}`);
  }
  const resolved = vars[ref[1]];
  if (!resolved) throw new Error(`未解析到 AntD 变量：${ref[1]}（--${name}）`);
  return resolved;
}

type Rgba = [number, number, number, number];

function parseColor(value: string): Rgba {
  if (value.startsWith('#')) {
    const hex = value.slice(1);
    const full = hex.length === 3 ? hex.split('').map(ch => ch + ch).join('') : hex;
    return [
      parseInt(full.slice(0, 2), 16),
      parseInt(full.slice(2, 4), 16),
      parseInt(full.slice(4, 6), 16),
      1,
    ];
  }
  const match = value.match(/rgba?\(([^)]+)\)/);
  if (!match) throw new Error(`无法解析颜色：${value}`);
  const parts = match[1].split(',').map(part => Number.parseFloat(part.trim()));
  return [parts[0], parts[1], parts[2], parts[3] ?? 1];
}

function blend(foreground: Rgba, background: Rgba): Rgba {
  const alpha = foreground[3];
  return [
    foreground[0] * alpha + background[0] * (1 - alpha),
    foreground[1] * alpha + background[1] * (1 - alpha),
    foreground[2] * alpha + background[2] * (1 - alpha),
    1,
  ];
}

function luminance([red, green, blue]: Rgba): number {
  const channel = (value: number) => {
    const normalized = value / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : Math.pow((normalized + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
}

function contrast(foreground: Rgba, background: Rgba): number {
  const fitted = foreground[3] < 1 ? blend(foreground, background) : foreground;
  const first = luminance(fitted);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

describe('市场 token 单源映射（AntD cssVar）', () => {
  it('所有 --mk-* 映射 AntD cssVar，浅/暗均可解析；无并列字面量色板', () => {
    const table = mapping();
    expect(Object.keys(table).length).toBeGreaterThanOrEqual(30);
    expect(css).not.toMatch(/\[data-mk-theme='dark'\]/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    for (const dark of [false, true]) {
      const vars = tokenVars(dark);
      for (const name of Object.keys(table)) {
        expect(() => resolve(name, vars), `${dark ? 'dark' : 'light'} --${name}`).not.toThrow();
      }
    }
  });

  it('主色/圆角映射到 AntD 主色与圆角 token（深海蓝与圆角由 preset 单源）', () => {
    const table = mapping();
    expect(table['mk-primary']).toBe('var(--ant-color-primary)');
    expect(table['mk-radius-card']).toBe('var(--ant-border-radius-lg)');
    expect(table['mk-radius-control']).toBe('var(--ant-border-radius)');
  });
});

describe('市场 chip 对比度（F-01）', () => {
  for (const dark of [false, true]) {
    const vars = tokenVars(dark);
    const label = dark ? '暗色' : '浅色';
    const surfaces = [parseColor(resolve('mk-bg-container', vars)), parseColor(resolve('mk-bg-elevated', vars))];

    it(`${label}：状态/中性/主色 chip 在容器与凸起两种底面上 ≥4.5`, () => {
      for (const surface of surfaces) {
        const pairs: Array<[string, Rgba, Rgba]> = [
          ['success', parseColor(resolve('mk-success-fg', vars)),
            blend(parseColor(resolve('mk-success-bg', vars)), surface)],
          ['warning', parseColor(resolve('mk-warning-fg', vars)),
            blend(parseColor(resolve('mk-warning-bg', vars)), surface)],
          ['error', parseColor(resolve('mk-error-fg', vars)),
            blend(parseColor(resolve('mk-error-bg', vars)), surface)],
          ['neutral', parseColor(resolve('mk-text-secondary', vars)),
            blend(parseColor(resolve('mk-bg-subtle', vars)), surface)],
          ['muted', parseColor(resolve('mk-text-tertiary', vars)),
            blend(parseColor(resolve('mk-bg-subtle', vars)), surface)],
          ['primary', parseColor(resolve('mk-primary-text', vars)),
            blend(parseColor(resolve('mk-primary-soft', vars)), surface)],
          ['selected', parseColor(resolve('mk-selected-fg', vars)),
            blend(parseColor(resolve('mk-selected-bg', vars)), surface)],
        ];
        for (const [name, foreground, background] of pairs) {
          const ratio = contrast(foreground, background);
          expect(ratio, `${label} ${name} 对比度 ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
});
