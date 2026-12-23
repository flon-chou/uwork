/**
 * 渲染层错误摘要共享契约（§12.5/§12.9）：字段白名单＝错误名、栈首帧、路由模板；
 * 不接收 error.message、整段栈或任何用户文本。主进程与渲染层共用同一归一逻辑。
 */

export const RENDERER_ERROR_CHANNEL = "diagnostics:renderer-error";

export interface RendererErrorReport {
  error_name: string;
  frame: string | null;
  route: string;
}

const ERROR_NAME_PATTERN = /^[A-Za-z0-9_.$-]{1,64}$/;
const MAX_FRAME_LENGTH = 160;

const STATIC_ROUTES = new Set([
  "/",
  "/experts",
  "/capabilities",
  "/knowledge",
  "/organization",
  "/login",
  "/register",
  "/forgot",
  "/invite",
]);

const SETTINGS_SECTIONS = new Set([
  "general",
  "appearance",
  "billing",
  "shortcuts",
  "notifications",
  "models",
  "capabilities",
  "experts",
  "memory",
  "storage",
  "archive",
  "data",
  "about",
]);

/** 路由模板：去查询串/锚点与动态参数，只认已登记页面模板，未知路由归一为 /other。 */
export function rendererRouteTemplate(rawPath: unknown): string {
  if (typeof rawPath !== "string") return "/";
  const pathname = rawPath.split(/[?#]/)[0] || "/";
  if (pathname === "/chat" || pathname.startsWith("/chat/")) return "/chat";
  if (pathname === "/settings") return "/settings";
  if (pathname.startsWith("/settings/")) {
    const section = pathname.slice("/settings/".length).split("/")[0];
    return SETTINGS_SECTIONS.has(section) ? `/settings/${section}` : "/settings";
  }
  return STATIC_ROUTES.has(pathname) ? pathname : "/other";
}

/** 首帧：取首个 `at` 帧（缺省首行），去查询串/锚点并截断，保持单行。 */
export function sanitizeFrame(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const first = lines.find((line) => line.startsWith("at ")) ?? lines[0];
  if (first === undefined) return null;
  const stripped = first.replace(/[?#][^\s)]*/g, "").replace(/\s+/g, " ");
  return stripped.length > 0 ? stripped.slice(0, MAX_FRAME_LENGTH) : null;
}

/** 白名单摘要归一：非对象返回 null；缺失或非法字段回落安全默认值。 */
export function sanitizeRendererErrorReport(raw: unknown): RendererErrorReport | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const errorName =
    typeof source.error_name === "string" && ERROR_NAME_PATTERN.test(source.error_name)
      ? source.error_name
      : "UnknownError";
  return {
    error_name: errorName,
    frame: sanitizeFrame(source.frame),
    route: rendererRouteTemplate(source.route),
  };
}
