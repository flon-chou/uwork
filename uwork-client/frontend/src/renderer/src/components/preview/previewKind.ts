/** 统一文件预览类型判定（US-CLI-207；client-infra §11.7）：按文件名/内容类型分派渲染器。 */

export type PreviewKind =
  | "pdf"
  | "docx"
  | "doc"
  | "xlsx"
  | "xls"
  | "csv"
  | "pptx"
  | "ppt"
  | "markdown"
  | "html"
  | "text"
  | "image"
  | "unsupported";

const IMAGE_MEDIA = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/svg+xml",
]);

function extensionOf(filename: string): string {
  const name = filename.toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1) : "";
}

/** 允许可视化预览的类型集合（旧版 .doc/.ppt 与未知类型仅文字视图或下载）。 */
export function isVisualPreviewKind(kind: PreviewKind): boolean {
  return kind !== "doc" && kind !== "ppt" && kind !== "unsupported";
}

export function isLegacyOfficeKind(kind: PreviewKind): boolean {
  return kind === "doc" || kind === "ppt";
}

export function isOfficeKind(kind: PreviewKind): boolean {
  return kind === "docx" || kind === "xlsx" || kind === "xls"
    || kind === "csv" || kind === "pptx";
}

export function isTextOnlyKind(kind: PreviewKind): boolean {
  return kind === "markdown" || kind === "text" || kind === "html";
}

export function previewKindOf(filename: string, mime: string | null | undefined): PreviewKind {
  const ext = extensionOf(filename);
  const baseMime = (mime ?? "").split(";")[0].trim().toLowerCase();
  if (ext === "pdf" || baseMime === "application/pdf") return "pdf";
  if (ext === "docx" || baseMime.includes("wordprocessingml")) return "docx";
  if (ext === "doc" || baseMime === "application/msword") return "doc";
  if (ext === "xlsx" || baseMime.includes("spreadsheetml")) return "xlsx";
  if (ext === "xls" || baseMime === "application/vnd.ms-excel") return "xls";
  if (ext === "csv" || baseMime === "text/csv") return "csv";
  if (ext === "pptx" || baseMime.includes("presentationml")) return "pptx";
  if (ext === "ppt" || baseMime === "application/vnd.ms-powerpoint") return "ppt";
  if (ext === "md" || ext === "markdown" || baseMime === "text/markdown" || baseMime === "text/x-markdown") {
    return "markdown";
  }
  if (ext === "html" || ext === "htm" || baseMime === "text/html" || baseMime === "application/xhtml+xml") {
    return "html";
  }
  if (IMAGE_MEDIA.has(baseMime) || ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"].includes(ext)) {
    return "image";
  }
  if (baseMime.startsWith("text/") || ["txt", "log", "json", "xml", "yaml", "yml", "ini", "toml", "ini"].includes(ext)) {
    return "text";
  }
  // 代码与其他纯文本：按扩展名可读 UTF-8 的常见类型一律文本视图
  if ([
    "js", "jsx", "ts", "tsx", "css", "scss", "less", "java", "kt", "go", "rs", "py",
    "rb", "php", "c", "cc", "cpp", "h", "hpp", "cs", "sh", "sql", "diff", "patch",
  ].includes(ext)) {
    return "text";
  }
  return "unsupported";
}

export function codeLanguageOf(filename: string): string | null {
  const ext = extensionOf(filename);
  const map: Record<string, string> = {
    js: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript",
    css: "css", html: "xml", htm: "xml", xml: "xml", json: "json",
    yaml: "yaml", yml: "yaml", py: "python", go: "go", rs: "rust",
    java: "java", kt: "kotlin", c: "c", cc: "cpp", cpp: "cpp", h: "c",
    hpp: "cpp", cs: "csharp", sh: "shell", sql: "sql", php: "php",
    rb: "ruby", toml: "ini", ini: "ini",
  };
  return map[ext] ?? null;
}
