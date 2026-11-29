// T11A 样式守卫（A1）：运营端 feature 页零色值字面量、零裸数字样式——间距/几何只走 token。
// 只扫 domains 目录；theme/token 定义与测试不在扫描面内。Node 官方 API 读文件。

import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

function walk(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function violations(): string[] {
  const files = walk('src/domains').filter(
    file => (file.endsWith('.tsx') || file.endsWith('.ts')) && !file.includes('__tests__'),
  );
  return files.flatMap(file => {
    const source = readFileSync(file, 'utf8');
    return [...source.matchAll(/style=\{\{[\s\S]*?\}\}/g)]
      .filter(block =>
        /#[0-9a-fA-F]{3,8}\b|rgba?\(|\b(?:width|height|margin|padding|fontSize|maxWidth|minWidth|top|bottom|left|right|gap)\s*:\s*[1-9]\d*/i.test(
          block[0],
        ),
      )
      .map(block => `${file}: ${block[0].slice(0, 120)}`);
  });
}

describe('运营端样式守卫（A1）', () => {
  it('feature 页不写色值字面量与裸数字样式', () => {
    expect(violations()).toEqual([]);
  });
});
