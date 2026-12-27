/** 预览渲染安全（client-infra §11.7）：消毒脚本/事件属性、禁外链资源、禁内联外联样式。 */

import DOMPurify from "dompurify";

const FORBID_TAGS = [
  "script", "iframe", "frame", "frameset", "object", "embed", "applet",
  "form", "input", "button", "select", "textarea", "base", "meta", "link",
];

const FORBID_ATTR = [
  "style", "srcset", "formaction", "action", "background", "ping",
  "srcdoc", "xlink:href",
];

const URL_ATTRS = new Set(["src", "href", "poster", "data", "cite"]);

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

/** 清理渲染容器内危险节点与外部资源引用（docx/pptx 渲染后、片段注入前后共用）。 */
export function sanitizeRenderedDom(container: HTMLElement): void {
  container.querySelectorAll(FORBID_TAGS.join(",")).forEach((node) => node.remove());
  container.querySelectorAll("*").forEach((element) => {
    const attrs = [...element.attributes];
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (name.startsWith("on") || name === "style" || name === "srcset") {
        element.removeAttribute(attr.name);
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
