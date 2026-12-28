/** XMarkdown 安全与稳定配置（聊天窗口重设计 Task 13；计划 §15 Step3；设计 §15/§18）。

- `escapeRawHtml=true` 且无关闭入口：模型输出里的原始 HTML 一律转义为纯文本展示（防 XSS）；
- `config:{gfm:true}`；components/componentsProps 全部为模块级稳定常量（引用不随渲染变化，避免重挂载）；
- 链接门：`openLinksInNewTab=true`，自定义 a 仅放行 https/http/mailto，显式点击统一经 main 的
  `chat:openExternal`（渲染层不自行开窗）；其余协议（javascript:/data:/ftp:/相对地址）不成锚点；
- 远程图片默认不渲染（红线）：markdown 图片一律折叠为占位文本，本地附件预览走 FileCard（Blocks 层）；
- CodeHighlighter 稳定映射：仅白名单语言走官方高亮，未知/未标注语言纯文本（不触发动态语言加载）；
- `hasNextChunk` 由 text 块 `stream_state` 派生（唯一驱动源＝生产归并 UWorkChatProvider：DELTA 到达复位 streaming，
  END/chat_permission_request/终态收口为 done/failed），本模块不另立状态；tail 恒为 false（无尾光标）；
- 打字机尊重系统 reduced-motion 偏好（§18）。
*/

import { CodeHighlighter } from "@ant-design/x";
import type { ComponentProps, StreamingOption, XMarkdownProps } from "@ant-design/x-markdown";

/** 链接协议白名单：仅 https/http/mailto（§15），解析失败按危险处理。 */
const SAFE_HREF_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function isSafeHref(href: string | undefined): boolean {
  if (href === undefined || href === "") return false;
  try {
    return SAFE_HREF_PROTOCOLS.has(new URL(href).protocol);
  } catch {
    return false;
  }
}

/** 显式点击统一经 main 桥开外链；桥缺失（测试/降级）时静默放弃，不做任何内联跳转。 */
function openExternal(href: string): void {
  void window.uwork?.chat?.openExternal?.(href);
}

/** x-markdown 原样属性里的 class/classname 已由 Renderer 合并入 className；剥掉避免 React 非法属性告警。 */
function domRest(rest: Record<string, unknown>): Record<string, unknown> {
  const { class: _class, classname: _classname, ...picked } = rest;
  return picked;
}

/** 安全链接：白名单协议成锚点、阻止默认导航并显式点击经 main；危险协议折叠为纯文本。 */
function MarkdownLink(props: ComponentProps) {
  const { domNode, streamStatus, href, children, ...rest } = props;
  void domNode;
  void streamStatus;
  const hrefText = typeof href === "string" ? href : undefined;
  if (!isSafeHref(hrefText)) {
    const { rel: _rel, target: _target, ...plainRest } = rest;
    return <span {...domRest(plainRest)}>{children}</span>;
  }
  const safeHref = hrefText as string;
  return (
    <a href={safeHref} target="_blank" rel="noopener noreferrer" {...domRest(rest)}
      onClick={(event) => {
        event.preventDefault();
        openExternal(safeHref);
      }}
      onAuxClick={(event) => {
        // 中键（button=1）不触发 onClick，默认行为＝开新窗并继承 preload 全桥（修复域 D1）：
        // 同口径阻止默认并经 main 白名单外开；右键（button=2）默认为上下文菜单，不动。
        if (event.button === 1) {
          event.preventDefault();
          openExternal(safeHref);
        }
      }}>
      {children}
    </a>
  );
}

/** 远程图片默认不渲染（红线）：折叠为占位文本，不发起任何网络加载。 */
function MarkdownImage(props: ComponentProps) {
  const { domNode, streamStatus, alt } = props;
  void domNode;
  void streamStatus;
  return (
    <span className="uw-chat-md-img-blocked">
      {typeof alt === "string" && alt !== "" ? `［图片：${alt}］` : "［图片已屏蔽］"}
    </span>
  );
}

/** GFM 表头语义：强制 `th scope="col"`（§15 读屏可辨表头）。 */
function MarkdownTableHeaderCell(props: ComponentProps) {
  const { domNode, streamStatus, children, ...rest } = props;
  void domNode;
  void streamStatus;
  return <th scope="col" {...domRest(rest)}>{children}</th>;
}

/** 围栏代码的 pre 只作透传：块级 code 组件自带滚动容器，避免 pre>pre 非法嵌套。 */
function MarkdownPre(props: ComponentProps) {
  const { domNode, streamStatus, children } = props;
  void domNode;
  void streamStatus;
  return <>{children}</>;
}

/** 高亮语言白名单：仅命中时挂官方 CodeHighlighter（PrismLight 按需加载）；未知语言纯文本。 */
const HIGHLIGHT_LANGS = new Set([
  "javascript", "js", "jsx", "typescript", "ts", "tsx", "json", "json5",
  "python", "py", "bash", "shell", "sh", "sql", "yaml", "yml", "toml",
  "html", "css", "java", "go", "rust", "c", "cpp", "markdown", "md",
]);

/** 块级代码：白名单语言走 CodeHighlighter；其余（含未知/未标注语言）纯文本并内部滚动。 */
function MarkdownCode(props: ComponentProps) {
  const { domNode, streamStatus, block, lang, children, ...rest } = props;
  void domNode;
  const normalizedLang = lang?.toLowerCase();
  if (block === true && normalizedLang !== undefined && HIGHLIGHT_LANGS.has(normalizedLang)) {
    // 多子节点时 String() 会逗号拼接损坏代码文本，防御性扁平化（复审 P2-2）
    const codeText = Array.isArray(children) ? children.map(String).join("") : String(children);
    return <CodeHighlighter lang={normalizedLang}>{codeText}</CodeHighlighter>;
  }
  if (block === true) {
    const { className, ...preRest } = domRest(rest);
    const preClassName = typeof className === "string" && className !== ""
      ? `uw-chat-md-code ${className}`
      : "uw-chat-md-code";
    return <pre className={preClassName} {...preRest}><code>{children}</code></pre>;
  }
  void streamStatus;
  return <code {...domRest(rest)}>{children}</code>;
}

/** 文档预览面块级代码：不挂硬编码浅色主题的 CodeHighlighter，统一走 token 化 pre/code 样式。 */
function MarkdownPreviewCode(props: ComponentProps) {
  const { domNode, streamStatus, block, lang, children, ...rest } = props;
  void domNode;
  void streamStatus;
  void lang;
  if (block === true) {
    const { className, ...preRest } = domRest(rest);
    const preClassName = typeof className === "string" && className !== ""
      ? `uw-chat-md-code ${className}`
      : "uw-chat-md-code";
    return <pre className={preClassName} {...preRest}><code>{children}</code></pre>;
  }
  return <code {...domRest(rest)}>{children}</code>;
}

/** 组件映射（模块级稳定常量；§15 禁止每次渲染新建映射对象）。 */
const MARKDOWN_COMPONENTS: NonNullable<XMarkdownProps["components"]> = {
  a: MarkdownLink,
  img: MarkdownImage,
  th: MarkdownTableHeaderCell,
  pre: MarkdownPre,
  code: MarkdownCode,
};

const MARKDOWN_PREVIEW_COMPONENTS: NonNullable<XMarkdownProps["components"]> = {
  ...MARKDOWN_COMPONENTS,
  code: MarkdownPreviewCode,
};

/** 组件附加 props（模块级稳定常量；外链补 rel，防 openLinksInNewTab 之外的新窗上下文泄漏）。 */
const MARKDOWN_COMPONENTS_PROPS: NonNullable<XMarkdownProps["componentsProps"]> = {
  a: { rel: "noopener noreferrer" },
};

/** XMarkdown 安全配置（无 streaming/content——streaming 由块状态派生，见 markdownStreaming）。 */
export const markdownConfig: Pick<
  XMarkdownProps, "escapeRawHtml" | "openLinksInNewTab" | "config" | "components" | "componentsProps"
> = {
  escapeRawHtml: true,
  openLinksInNewTab: true,
  config: { gfm: true },
  components: MARKDOWN_COMPONENTS,
  componentsProps: MARKDOWN_COMPONENTS_PROPS,
};

/** 文档预览配置（能力详情等只读预览面）：安全口径同聊天，代码块纯文本走主题 token。 */
export const markdownPreviewConfig: Pick<
  XMarkdownProps, "escapeRawHtml" | "openLinksInNewTab" | "config" | "components" | "componentsProps"
> = {
  ...markdownConfig,
  components: MARKDOWN_PREVIEW_COMPONENTS,
};

/** 系统 reduced-motion 偏好（§18：动效尊重系统设置）。 */
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 流式参数：`hasNextChunk` 由 text 块 `stream_state` 派生（唯一驱动源＝UWorkChatProvider 块状态机）；
 * 权限请求/终态收口时 reduce 已把 streaming 置为 done/failed → hasNextChunk=false 刷新最终内容；
 * tail 恒 false（无尾光标）；`incompleteMarkdown:"complete"` 让半截行内语法即时可读。
 */
export function markdownStreaming(streaming: boolean): StreamingOption {
  if (!streaming) return { hasNextChunk: false, typewriter: false, tail: false };
  return {
    hasNextChunk: true,
    typewriter: !prefersReducedMotion(),
    tail: false,
    incompleteMarkdown: "complete",
  };
}
