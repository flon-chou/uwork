/** 剥离 Markdown 文档开头的 YAML frontmatter 头，只保留正文供预览渲染。 */
export function stripFrontmatter(content: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(content);
  const body = match === null ? content : content.slice(match[0].length);
  return body.replace(/^\r?\n+/, "");
}
