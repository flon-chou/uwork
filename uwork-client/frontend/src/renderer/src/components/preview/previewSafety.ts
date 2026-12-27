/** 预览渲染安全（client-infra §11.7）：消毒脚本/事件属性、禁外链资源、消毒 CSS 外联与执行入口。 */

import DOMPurify from "dompurify";

const FORBID_TAGS = [
  "script", "iframe", "frame", "frameset", "object", "embed", "applet",
  "form", "input", "button", "select", "textarea", "base", "meta", "link",
  "style",
];

const FORBID_ATTR = [
  "style", "srcset", "formaction", "action", "background", "ping",
  "srcdoc", "xlink:href",
];

const URL_ATTRS = new Set(["src", "href", "poster", "data", "cite"]);
const REMOVE_ATTRS = new Set(["xlink:href"]);

function safeResourceUrl(value: string): string | null {
  const trimmed = value.trim();
  if (/^data:image\//i.test(trimmed) || /^data:font\//i.test(trimmed)) return trimmed;
  if (/^blob:/i.test(trimmed)) return trimmed;
  return null;
}

function safeLinkUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.startsWith("#")) return trimmed;
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
  return null;
}

function unescapeCss(value: string): string {
  return value
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/\\(.)/g, "$1");
}

/** 允许保留在 CSS 中的本地引用：同文档片段（#id，SVG 渐变/裁剪等）与内嵌资源；其余 URL 一律剥离。 */
const SAFE_CSS_URL = /^(?:#|blob:|data:image\/|data:font\/)/i;

/** 扫描 url(...)：合法本地引用原样保留，其余整体替换为括号平衡的 none()；未闭合 url( 前缀同样中和。 */
function scrubCssUrls(css: string): string {
  const opener = /\burl\s*\(/gi;
  let result = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(css)) !== null) {
    const start = match.index;
    const contentStart = start + match[0].length;
    let quote: string | null = null;
    let closeIndex = -1;
    for (let i = contentStart; i < css.length; i += 1) {
      const ch = css[i];
      if (quote !== null) {
        if (ch === "\\") {
          i += 1;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === ")") {
        closeIndex = i;
        break;
      }
    }
    if (closeIndex === -1) {
      result += `${css.slice(cursor, start)}none()`;
      cursor = contentStart;
      opener.lastIndex = contentStart;
      continue;
    }
    const raw = css.slice(contentStart, closeIndex).trim();
    const quoted = raw.length >= 2
      && ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")));
    const target = quoted ? raw.slice(1, -1).trim() : raw;
    result += SAFE_CSS_URL.test(target)
      ? css.slice(cursor, closeIndex + 1)
      : `${css.slice(cursor, start)}none()`;
    cursor = closeIndex + 1;
    opener.lastIndex = closeIndex + 1;
  }
  result += css.slice(cursor);
  return result;
}

/** 消毒 CSS：剥 @import、外链 url()、image-set()、expression()、behavior/-moz-binding 等外联与执行入口；
 *  保留同文档片段与内嵌 data/blob 资源引用。 */
export function scrubCss(css: string): string {
  return scrubCssUrls(
    unescapeCss(css)
      .replace(/@import\b[^;]*(?:;|$)/gi, " ")
      .replace(/(^|[;{])\s*(?:behavior|-moz-binding)\s*:[^;}]*/gi, "$1")
      .replace(/(^|[^a-z0-9_-])(?:-webkit-)?image-set\s*\(/gi, "$1none(")
      .replace(/\bexpression\s*\(/gi, "none(")
      .replace(/\bjavascript\s*:/gi, "none:"),
  );
}

/** 清理渲染容器内危险节点与外部资源引用（docx/pptx 渲染后、片段注入前后共用）。
 *  <style> 不做整段删除（docx/pptx 排版依赖），改 CSS 消毒剥外联与执行入口。 */
export function sanitizeRenderedDom(container: HTMLElement): void {
  container.querySelectorAll(FORBID_TAGS.join(",")).forEach((node) => {
    if (node.tagName.toLowerCase() === "style") {
      const scrubbed = scrubCss(node.textContent ?? "");
      if (scrubbed.trim() === "") node.remove();
      else node.textContent = scrubbed;
      return;
    }
    node.remove();
  });
  container.querySelectorAll("*").forEach((element) => {
    const attrs = [...element.attributes];
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (REMOVE_ATTRS.has(name) || name.startsWith("on") || name === "srcset") {
        element.removeAttribute(attr.name);
        continue;
      }
      if (name === "style") {
        const safeStyle = scrubCss(value);
        if (safeStyle.trim() === "") element.removeAttribute(attr.name);
        else if (safeStyle !== value) element.setAttribute("style", safeStyle);
        continue;
      }
      if (URL_ATTRS.has(name)) {
        const isLink = element.tagName.toLowerCase() === "a" && name === "href";
        const safe = isLink ? safeLinkUrl(value) : safeResourceUrl(value);
        if (safe === null) element.removeAttribute(attr.name);
        else if (safe !== value) element.setAttribute(attr.name, safe);
      }
    }
  });
}

/** 片段 HTML 消毒（Markdown/HTML 预览）：DOMPurify 剥离脚本与事件属性后再清外链资源。 */
export function sanitizeHtmlFragment(html: string): string {
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS,
    FORBID_ATTR,
  }) as string;
  const template = document.createElement("template");
  template.innerHTML = clean;
  sanitizeRenderedDom(template.content as unknown as HTMLElement);
  return template.innerHTML;
}

/** 读取渲染容器纯文本（文字视图提取；折叠空白行）。 */
export function textOfRenderedDom(container: HTMLElement): string {
  return (container.innerText ?? container.textContent ?? "").trim();
}
