/** Markdown 顶部 YAML frontmatter 解析与剥离：正文供渲染，元信息供预览展示。 */

export interface FrontmatterEntry {
  key: string;
  value: string;
}

export interface FrontmatterSplit {
  entries: FrontmatterEntry[];
  body: string;
}

const FRONTMATTER_RE = /^---\r?\n(?:([\s\S]*?)\r?\n)?---(?:\r?\n|$)/;
const KEY_LINE_RE = /^([^\s:#][^:]*):(?:[ \t]+(.*))?$/;
const LIST_ITEM_RE = /^[ \t]*-[ \t]*(.*)$/;
const BLOCK_SCALAR_RE = /^[|>][0-9+-]*$/;

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const quote = trimmed[0];
    if ((quote === '"' || quote === "'") && trimmed.endsWith(quote)) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function dedent(lines: string[]): string[] {
  const indents = lines
    .filter((line) => line.trim() !== "")
    .map((line) => /^[ \t]*/.exec(line)?.[0].length ?? 0);
  const width = indents.length > 0 ? Math.min(...indents) : 0;
  return lines.map((line) => (line.trim() === "" ? "" : line.slice(width)));
}

function parseFrontmatterEntries(raw: string): FrontmatterEntry[] {
  const lines = raw.split(/\r?\n/);
  const entries: FrontmatterEntry[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();
    index += 1;
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const match = KEY_LINE_RE.exec(line);
    if (match === null) continue;
    const key = match[1].trim();
    const inline = (match[2] ?? "").trim();
    const continuation: string[] = [];
    while (index < lines.length && (/^[ \t]/.test(lines[index]) || lines[index].trim() === "")) {
      continuation.push(lines[index]);
      index += 1;
    }
    while (continuation.length > 0 && continuation[continuation.length - 1].trim() === "") {
      continuation.pop();
    }
    const meaningful = continuation.filter((item) => item.trim() !== "");
    let value: string;
    if (BLOCK_SCALAR_RE.test(inline)) {
      const block = dedent(continuation);
      value = inline.startsWith(">")
        ? block.filter((item) => item !== "").join(" ").trim()
        : block.join("\n").trim();
    } else if (inline === "") {
      if (meaningful.length > 0 && meaningful.every((item) => LIST_ITEM_RE.test(item))) {
        value = meaningful
          .map((item) => unquote(LIST_ITEM_RE.exec(item)?.[1] ?? ""))
          .filter((item) => item !== "")
          .join("、");
      } else if (meaningful.length > 0) {
        value = dedent(meaningful).join("\n").trim();
      } else {
        value = "";
      }
    } else if (meaningful.length > 0) {
      value = [inline, ...dedent(meaningful).map((item) => item.trim())].join(" ");
    } else {
      value = unquote(inline);
    }
    if (value !== "") entries.push({ key, value });
  }
  return entries;
}

export function parseFrontmatter(content: string): FrontmatterSplit {
  const match = FRONTMATTER_RE.exec(content);
  if (match === null) return { entries: [], body: content };
  const entries = parseFrontmatterEntries(match[1] ?? "");
  if (entries.length === 0) return { entries: [], body: content };
  const body = content.slice(match[0].length).replace(/^\r?\n+/, "");
  return { entries, body };
}

/** 剥离 Markdown 文档开头的 YAML frontmatter 头，只保留正文供预览渲染。 */
export function stripFrontmatter(content: string): string {
  return parseFrontmatter(content).body;
}
