// SKILL.md 解析工具：从 SKILL.md 文件内容提取 YAML frontmatter 元数据与 Markdown body（移植 AC skillParser）。
// 单一实现约定：底层 parseFrontmatterBlocks 产出顶层字段、metadata 嵌套块与正文，
// parseSkillMd（语义字段）与 parseFrontmatterFields（预览全字段）共同消费它，消费方不得再各写一份行切分逻辑。
// 简化版 YAML 解析，覆盖已支持的字段类型：顶层 key: value、metadata 嵌套 map（缩进 2 空格）、
// tags 数组（[a, b] / a, b / 单值三种写法）、多行块标量（>-、>、|-、|）。不引入 js-yaml 等额外依赖。

/** 解析后的 SKILL.md 数据。字段全部 optional，未匹配到时不输出。 */
export interface ParsedSkill {
  name?: string;
  displayName?: string;
  description?: string;
  tags?: string[];
  version?: string;
  author?: string;
  /** Markdown 指令体（frontmatter 之后的内容），始终存在（可为空字符串）。 */
  body: string;
}

/** frontmatter 分块解析结果。 */
export interface FrontmatterBlocks {
  /** 顶层标量字段（块标量已折叠为其值）。 */
  topLevel: Record<string, string>;
  /** metadata 嵌套块字段。 */
  metadata: Record<string, string>;
  /** frontmatter 之后的正文。 */
  body: string;
  /** 是否存在 frontmatter 块。 */
  hasFrontmatter: boolean;
}

/** 底层分块解析：一次扫描同时产出顶层字段、metadata 嵌套块与正文。 */
export function parseFrontmatterBlocks(raw: string): FrontmatterBlocks {
  const trimmed = (raw ?? '').replace(/^\s+/, '');
  // 匹配以 --- 起止的 YAML 块，容忍 \r\n 与 \n；body 为块后所有内容
  const fmRegex = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
  const match = trimmed.match(fmRegex);
  if (!match) {
    return {topLevel: {}, metadata: {}, body: trimmed, hasFrontmatter: false};
  }

  const topLevel: Record<string, string> = {};
  const metadata: Record<string, string> = {};
  const lines = match[1].split(/\r?\n/);
  let inMetadata = false;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    // metadata 块内的缩进行
    if (inMetadata && /^\s{2,}\S/.test(line)) {
      const nested = line.match(/^\s+([\w-]+):\s*(.*)$/);
      if (nested) {
        metadata[nested[1]] = stripQuotes(nested[2].trim());
      }
      i++;
      continue;
    }
    const top = line.match(/^([\w-]+):\s*(.*)$/);
    if (!top) {
      i++;
      continue;
    }
    const key = top[1];
    const rawValue = top[2].trim();
    if (key === 'metadata') {
      inMetadata = true;
      i++;
      continue;
    }
    inMetadata = false;
    // YAML 块标量指示符：>-  >  |-  |
    if (/^[>|]-?$/.test(rawValue)) {
      const chomp = rawValue;
      const blockLines: string[] = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === '')) {
        blockLines.push(lines[i].trim() === '' ? '' : lines[i].trim());
        i++;
      }
      if (chomp === '>-' || chomp === '|-') {
        while (blockLines.length > 0 && blockLines[blockLines.length - 1] === '') blockLines.pop();
      }
      // > 家族折叠为单行；| 家族保留换行
      topLevel[key] = chomp.startsWith('>')
        ? blockLines.filter(line => line !== '').join(' ')
        : blockLines.join('\n');
      continue;
    }
    topLevel[key] = stripQuotes(rawValue);
    i++;
  }

  return {topLevel, metadata, body: match[2], hasFrontmatter: true};
}

/** 解析 SKILL.md 原始文本为语义字段；无 frontmatter 块时仅返回 body。 */
export function parseSkillMd(raw: string): ParsedSkill {
  const {topLevel, metadata, body, hasFrontmatter} = parseFrontmatterBlocks(raw);
  if (!hasFrontmatter) {
    return {body};
  }

  const result: ParsedSkill = {body};
  if (topLevel.name) result.name = topLevel.name;
  // display-name 为规范键（与服务端同口径），驼峰 displayName 仅在规范键缺失时兜底
  const displayName = topLevel['display-name'] ?? topLevel.displayName;
  if (displayName) result.displayName = displayName;
  if (topLevel.description) result.description = topLevel.description;
  if (metadata.version) result.version = stripQuotes(metadata.version);
  if (metadata.author) result.author = metadata.author;
  if (metadata.tags) {
    const tags = parseTagsValue(metadata.tags);
    if (tags.length > 0) result.tags = tags;
  }
  return result;
}

/** 提取 frontmatter 全部顶层标量字段，供预览元数据信息卡渲染。 */
export function parseFrontmatterFields(raw: string): Record<string, string> | null {
  const {topLevel, hasFrontmatter} = parseFrontmatterBlocks(raw);
  return hasFrontmatter && Object.keys(topLevel).length > 0 ? topLevel : null;
}

function stripQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/** tags 三种写法：[tag1, tag2]、tag1, tag2、单值。 */
function parseTagsValue(raw: string): string[] {
  let value = raw.trim();
  if (!value) return [];
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1);
  }
  return value
    .split(',')
    .map(tag => stripQuotes(tag.trim()))
    .filter(tag => tag.length > 0);
}