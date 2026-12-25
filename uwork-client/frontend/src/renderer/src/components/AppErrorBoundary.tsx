import { Button, Result } from "antd";
import { Component, type ReactNode } from "react";
import { reportRendererError } from "../diagnostics";

interface AppErrorBoundaryProps {
  children: ReactNode;
  level?: "root" | "card";
  /** 主卡级兜底语境：设置页、聊天页与其他页面分开口径。 */
  scope?: "chat" | "settings" | "page";
}

interface AppErrorBoundaryState {
  failed: boolean;
}

/** 生产安装版经 win.loadFile ＋ HashRouter 加载，file: 下赋绝对路径会指向不存在的文件。 */
export function navigateReturnPath(
  path: string,
  location: Pick<Location, "protocol" | "hash" | "assign"> = window.location,
): void {
  if (location.protocol === "file:") {
    location.hash = `#${path}`;
    return;
  }
  location.assign(path);
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    reportRendererError(error);
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const root = this.props.level !== "card";
    const settings = !root && this.props.scope === "settings";
    const page = !root && this.props.scope === "page";
    const title = root
      ? "界面暂时无法显示"
      : settings
        ? "设置页暂时无法显示"
        : page
          ? "页面暂时无法显示"
          : "对话暂时无法显示";
    const subTitle = root
      ? "可以重新载入界面，或返回新会话。"
      : settings
        ? "侧栏与外壳仍可使用，请切换其他设置页或重新载入界面。"
        : page
          ? "侧栏与外壳仍可使用，请切换其他页面或重新载入界面。"
          : "侧栏与外壳仍可使用，请重新打开会话。";
    const returnLabel = root
      ? "返回新会话"
      : settings
        ? "返回设置首页"
        : page
          ? "返回首页"
          : "返回新会话";
    const returnPath = settings ? "/settings/general" : page ? "/" : "/chat";
    return (
      <Result
        status="warning"
        title={title}
        subTitle={subTitle}
        extra={[
          <Button key="reload" onClick={() => window.location.reload()}>重新载入界面</Button>,
          <Button key="new" type="primary" onClick={() => navigateReturnPath(returnPath)}>{returnLabel}</Button>,
        ]}
      />
    );
  }
}
