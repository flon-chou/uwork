// F-01 对比度回归（11px 状态/标签 chip）：按有效合成背景 ≥4.5。
// 数值真源＝market.css 的 --mk-* 声明（浅色 :root 兜底；暗色 [data-mk-theme='dark'] 覆盖），
// 与 StatusTag 消费的 `.mk-chip--*` 配方同源；不在此处维护第二套色值。

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';

const css = readFileSync(path.resolve(process.cwd(), 'src/theme/market.css'), 'utf8');

function block(selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`缺少选择器：${selector}`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

function variable(scope: string, name: string): string {
  const match = block(scope).match(new RegExp(`--${name}:\\s*([^;]+);`));
  if (!match) throw new Error(`缺少变量：--${name}`);
  return match[1].trim();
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

const LIGHT = ':root {';
const DARK = "[data-mk-theme='dark'] {";

describe('市场 chip 对比度（F-01）', () => {
  it('浅色：已发布/需授权/失败 与 中性/弱化标签 ≥4.5（有效合成背景）', () => {
    const container = parseColor(variable(LIGHT, 'mk-bg-container'));
    const subtle = blend(parseColor(variable(LIGHT, 'mk-bg-subtle')), container);
    const pairs: Array<[string, Rgba, Rgba]> = [
      ['success', parseColor(variable(LIGHT, 'mk-success-fg')),
        blend(parseColor(variable(LIGHT, 'mk-success-bg')), container)],
      ['warning', parseColor(variable(LIGHT, 'mk-warning-fg')),
        blend(parseColor(variable(LIGHT, 'mk-warning-bg')), container)],
      ['error', parseColor(variable(LIGHT, 'mk-error-fg')),
        blend(parseColor(variable(LIGHT, 'mk-error-bg')), container)],
      ['neutral', parseColor(variable(LIGHT, 'mk-text-secondary')), subtle],
      ['muted', parseColor(variable(LIGHT, 'mk-text-tertiary')), subtle],
    ];
    for (const [name, foreground, background] of pairs) {
      const ratio = contrast(foreground, background);
      expect(ratio, `${name} 对比度 ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('暗色：状态/中性 chip 在容器与凸起两种底面上 ≥4.5', () => {
    const surfaces = [
      parseColor(variable(DARK, 'mk-bg-container')),
      parseColor(variable(DARK, 'mk-bg-elevated')),
    ];
    for (const surface of surfaces) {
      const pairs: Array<[string, Rgba, Rgba]> = [
        ['success', parseColor(variable(DARK, 'mk-success-fg')),
          blend(parseColor(variable(DARK, 'mk-success-bg')), surface)],
        ['warning', parseColor(variable(DARK, 'mk-warning-fg')),
          blend(parseColor(variable(DARK, 'mk-warning-bg')), surface)],
        ['error', parseColor(variable(DARK, 'mk-error-fg')),
          blend(parseColor(variable(DARK, 'mk-error-bg')), surface)],
        ['neutral', parseColor(variable(DARK, 'mk-text-secondary')),
          blend(parseColor(variable(DARK, 'mk-bg-subtle')), surface)],
        ['muted', parseColor(variable(DARK, 'mk-text-tertiary')),
          blend(parseColor(variable(DARK, 'mk-bg-subtle')), surface)],
      ];
      for (const [name, foreground, background] of pairs) {
        const ratio = contrast(foreground, background);
        expect(ratio, `${name} 对比度 ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});