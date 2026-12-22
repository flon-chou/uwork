import { Button, Result } from "antd";
import { Component, type ReactNode } from "react";
import { reportRendererError } from "../diagnostics";

interface AppErrorBoundaryProps {
  children: ReactNode;
  level?: "root" | "card";
}

interface AppErrorBoundaryState {
  failed: boolean;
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
    return (
      <Result
        status="warning"
        title={root ? "界面暂时无法显示" : "对话暂时无法显示"}
        subTitle={root ? "可以重新载入界面，或返回新会话。" : "侧栏与外壳仍可使用，请重新打开会话。"}
        extra={[
          <Button key="reload" onClick={() => window.location.reload()}>重新载入界面</Button>,
          <Button key="new" type="primary" onClick={() => window.location.assign("/chat")}>返回新会话</Button>,
        ]}
      />
    );
  }
}
