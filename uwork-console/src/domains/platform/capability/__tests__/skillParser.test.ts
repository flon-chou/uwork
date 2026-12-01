// SKILL.md frontmatter 解析定向测试（Task 16）：顶层键/metadata 嵌套/tags 三写法/块标量/
// 引号去壳/无 frontmatter 的正文兜底。纯逻辑，不渲染组件。

import {describe, expect, it} from 'vitest';
import {parseFrontmatterBlocks, parseFrontmatterFields, parseSkillMd} from '../skillParser';

describe('parseSkillMd', () => {
  it('解析顶层 name/display-name/description 与正文', () => {
    const raw = [
      '---',
      'name: weekly-report',
      'display-name: 周报助手',
      'description: 汇总一周文档',
      '---',
      '',
      '# 周报',
      '正文内容',
    ].join('\n');

    const parsed = parseSkillMd(raw);
    expect(parsed.name).toBe('weekly-report');
    expect(parsed.displayName).toBe('周报助手');
    expect(parsed.description).toBe('汇总一周文档');
    expect(parsed.body).toContain('# 周报');
  });

  it('兼容驼峰 displayName 兜底（规范键缺失时）', () => {
    const parsed = parseSkillMd('---\nname: x\ndisplayName: 驼峰名\n---\n');
    expect(parsed.displayName).toBe('驼峰名');
  });

  it('去除键值两侧的单/双引号', () => {
    const parsed = parseSkillMd('---\nname: "quoted"\ndescription: \'单引号描述\'\n---\n');
    expect(parsed.name).toBe('quoted');
    expect(parsed.description).toBe('单引号描述');
  });

  it('解析 metadata 嵌套块的 version/author 与 tags 三种写法', () => {
    const inline = parseSkillMd([
      '---', 'name: a', 'metadata:', '  version: 1.2.0', '  author: uwork',
      '  tags: [tag1, "tag2"]', '---',
    ].join('\n'));
    expect(inline.version).toBe('1.2.0');
    expect(inline.author).toBe('uwork');
    expect(inline.tags).toEqual(['tag1', 'tag2']);

    const comma = parseSkillMd('---\nname: a\nmetadata:\n  tags: t1, t2, t3\n---\n');
    expect(comma.tags).toEqual(['t1', 't2', 't3']);

    const single = parseSkillMd('---\nname: a\nmetadata:\n  tags: solo\n---\n');
    expect(single.tags).toEqual(['solo']);
  });

  it('折叠块标量（>-）与保留换行块标量（|）', () => {
    const folded = parseSkillMd([
      '---', 'name: a', 'description: >-',
      '  第一行', '  第二行', '---',
    ].join('\n'));
    expect(folded.description).toBe('第一行 第二行');

    const literal = parseSkillMd([
      '---', 'name: a', 'description: |', '  第一行', '  第二行', '---',
    ].join('\n'));
    expect(literal.description).toBe('第一行\n第二行');
  });

  it('无 frontmatter 时只返回正文', () => {
    const parsed = parseSkillMd('# 只有正文\n内容');
    expect(parsed.name).toBeUndefined();
    expect(parsed.body).toBe('# 只有正文\n内容');
    expect(parseFrontmatterBlocks('# 只有正文').hasFrontmatter).toBe(false);
  });

  it('兼容 CRLF 换行', () => {
    const parsed = parseSkillMd('---\r\nname: crlf\r\n---\r\n正文');
    expect(parsed.name).toBe('crlf');
    expect(parsed.body).toBe('正文');
  });

  it('parseFrontmatterFields 返回全部顶层标量字段', () => {
    const fields = parseFrontmatterFields('---\nname: a\nlicense: MIT\n---\n');
    expect(fields).toEqual({name: 'a', license: 'MIT'});
    expect(parseFrontmatterFields('无 frontmatter')).toBeNull();
  });
});