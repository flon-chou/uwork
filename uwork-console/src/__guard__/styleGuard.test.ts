// T11A 样式守卫（A1）：运营端 feature 页与共享组件零色值字面量、零裸数字样式——间距/几何只走 token。
// 扫描 domains 与 components 的内联 style 以及 CSSProperties 常量对象；theme/token 定义与测试不在扫描面内。

import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

function walk(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

/** 色值字面量或裸数字样式（间距/尺寸/圆角；0 与非数字表达式不拦截）。 */
const LITERAL_STYLE =
  /#[0-9a-fA-F]{3,8}\b|rgba?\(|\b(?:width|height|margin|marginTop|marginBottom|marginLeft|marginRight|padding|paddingTop|paddingBottom|paddingLeft|paddingRight|fontSize|maxWidth|minWidth|top|bottom|left|right|gap|borderRadius)\s*:\s*[1-9]\d*/i;

function styleBlocks(source: string): string[] {
  const inline = [...source.matchAll(/style=\{\{[\s\S]*?\}\}/g)].map(match => match[0]);
  const constants = [...source.matchAll(/: CSSProperties\s*=\s*\{[\s\S]*?\};/g)].map(match => match[0]);
  return [...inline, ...constants];
}

function violations(): string[] {
  const files = ['src/domains', 'src/components'].flatMap(dir => walk(dir)).filter(
    file => (file.endsWith('.tsx') || file.endsWith('.ts')) && !file.includes('__tests__'),
  );
  return files.flatMap(file => {
    const source = readFileSync(file, 'utf8');
    return styleBlocks(source)
      .filter(block => LITERAL_STYLE.test(block))
      .map(block => `${file}: ${block.slice(0, 120)}`);
  });
}

describe('运营端样式守卫（A1）', () => {
  it('feature 页与共享组件不写色值字面量与裸数字样式', () => {
    expect(violations()).toEqual([]);
  });
});
