import JSZip from 'jszip';
import {describe, expect, it} from 'vitest';
import {
  PLUGIN_UPLOAD_MAX_BYTES,
  entryPathOf,
  isJunkEntry,
  packDirectoryToZip,
} from '../pluginDirectoryPack';

function fileOf(name: string, content = 'x', relativePath?: string): File {
  const file = new File([content], name, {type: 'application/octet-stream'});
  if (relativePath !== undefined) {
    Object.defineProperty(file, 'webkitRelativePath', {value: relativePath, configurable: true});
  }
  return file;
}

describe('pluginDirectoryPack 纯逻辑（§7.4 插件目录打包）', () => {
  it('上限常量与后端/规格一致（200MB）', () => {
    expect(PLUGIN_UPLOAD_MAX_BYTES).toBe(200 * 1024 * 1024);
  });

  it('剔除系统杂物：.DS_Store / __MACOSX / Thumbs.db（含子路径）', () => {
    expect(isJunkEntry('.DS_Store')).toBe(true);
    expect(isJunkEntry('sub/.DS_Store')).toBe(true);
    expect(isJunkEntry('__MACOSX/._capability.json')).toBe(true);
    expect(isJunkEntry('Thumbs.db')).toBe(true);
    expect(isJunkEntry('sub/Thumbs.db')).toBe(true);
    expect(isJunkEntry('capability.json')).toBe(false);
    expect(isJunkEntry('skills/demo/SKILL.md')).toBe(false);
  });

  it('目录相对路径剥去所选容器根段；无回填时退回文件名', () => {
    expect(entryPathOf(fileOf('capability.json', 'x', 'demo-plugin/capability.json')))
      .toBe('capability.json');
    expect(entryPathOf(fileOf('SKILL.md', 'x', 'demo-plugin/skills/a/SKILL.md')))
      .toBe('skills/a/SKILL.md');
    expect(entryPathOf(fileOf('capability.json', 'x', 'demo-plugin/capability.json'.split('/').pop()!)))
      .toBe('capability.json');
    expect(entryPathOf(fileOf('plugin.json'))).toBe('plugin.json');
  });

  it('目录打包：容器根即所选文件夹、标准容器固定位原样保留、杂物不入包、可被 JSZip 复核', async () => {
    const pluginSchema = 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json';
    const mcpSchema = 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json';
    const files = [
      fileOf('capability.json', '{"a":1}', 'demo-plugin/capability.json'),
      fileOf('plugin.json', JSON.stringify({$schema: pluginSchema, name: 'demo-plugin'}),
        'demo-plugin/plugin.json'),
      fileOf('SKILL.md', '---\nname: greet\ndescription: d\n---\n',
        'demo-plugin/skills/greet/SKILL.md'),
      fileOf('mcp.json', JSON.stringify({$schema: mcpSchema, mcpServers: {}}),
        'demo-plugin/mcp.json'),
      fileOf('.DS_Store', 'junk', 'demo-plugin/.DS_Store'),
      fileOf('._capability.json', 'junk', 'demo-plugin/__MACOSX/._capability.json'),
      fileOf('Thumbs.db', 'junk', 'demo-plugin/Thumbs.db'),
    ];
    const {blob, name} = await packDirectoryToZip(files);
    expect(name).toBe('plugin-directory.zip');
    const zip = await JSZip.loadAsync(blob);
    const entries = Object.keys(zip.files).filter(entry => !zip.files[entry]!.dir).sort();
    expect(entries).toEqual([
      'capability.json',
      'mcp.json',
      'plugin.json',
      'skills/greet/SKILL.md',
    ]);
    expect(await zip.file('capability.json')!.async('string')).toBe('{"a":1}');
    expect(JSON.parse(await zip.file('plugin.json')!.async('string')).name).toBe('demo-plugin');
  });
});