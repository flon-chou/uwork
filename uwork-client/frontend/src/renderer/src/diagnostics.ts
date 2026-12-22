/**
 * 渲染层错误摘要上报（§12.5/§12.9）：只经 preload `diagnostics.reportRendererError`
 * 单方法上报错误名、栈首帧与路由模板；不持有 trace_id，不写文件。
 */

import { errorNameOf } from "../../shared/safe-error";
import {
  sanitizeRendererErrorReport,
} from "../../shared/renderer-error";

export function reportRendererError(error: unknown): void {
  try {
    if (typeof window === "undefined") return;
    const stack =
      error instanceof Error && typeof error.stack === "string" ? error.stack : null;
    const report = sanitizeRendererErrorReport({
      error_name: errorNameOf(error),
      frame: stack,
      route: window.location.pathname,
    });
    if (report === null) return;
    void window.uwork?.diagnostics?.reportRendererError(report);
  } catch {
    // 上报失败不影响渲染层错误呈现
  }
}

/** 安装 window error / unhandledrejection 采集；返回取消函数。 */
export function installRendererErrorReporting(): () => void {
  if (typeof window === "undefined") return () => {};
  const onError = (event: ErrorEvent): void => {
    reportRendererError(event.error);
  };
  const onRejection = (event: PromiseRejectionEvent): void => {
    reportRendererError(event.reason);
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
