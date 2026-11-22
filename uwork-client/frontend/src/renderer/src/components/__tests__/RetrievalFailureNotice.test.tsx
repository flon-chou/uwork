// 检索失败提示位组件判据（T-c08；US-CLI-76；§8.12）：
// 普通故障＝警告＋「重试检索」入口＋主流程不阻断说明；fatal（耗尽/鉴权拒绝）
// ＝错误态停链提示（无重试按钮，重试须重新校验）；rerank 失败保向量序标注。
// Chat 页消费待泳道 a 并回后由统筹接线——本文件为独立承载测试位。

import {fireEvent, render, screen} from "@testing-library/react";
import {describe, expect, it, vi} from "vitest";
import {RerankFailureNotice, RetrievalFailureNotice} from "../RetrievalFailureNotice";

describe("检索失败提示位（T-c08）", () => {
  it("普通检索故障：警告态＋重试入口＋不阻断说明", () => {
    const onRetry = vi.fn();
    render(
      <RetrievalFailureNotice
        code="retryable"
        detail="连接超时"
        retryable={true}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByText("知识库检索失败")).toBeInTheDocument();
    expect(screen.getByText(/主流程回复不受阻断，可重试检索/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("retry-retrieval"));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(screen.getByText("分型：retryable")).toBeInTheDocument();
  });

  it("耗尽/鉴权拒绝：错误态停链提示，无重试入口", () => {
    render(
      <RetrievalFailureNotice
        code="quota_exhausted"
        detail="[FATAL:QUOTA]余额不足"
        retryable={false}
      />,
    );
    expect(screen.getByText("知识库检索已停止后续调用")).toBeInTheDocument();
    expect(screen.getByText(/重试前须重新校验额度与授权/)).toBeInTheDocument();
    expect(screen.queryByTestId("retry-retrieval")).toBeNull();
  });

  it("rerank 失败：保向量序标注（best-effort 口径）", () => {
    render(<RerankFailureNotice />);
    expect(screen.getByText(/重排失败：已保留向量序结果并标注/)).toBeInTheDocument();
  });
});
