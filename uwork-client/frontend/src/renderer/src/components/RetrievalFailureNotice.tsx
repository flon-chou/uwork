// 检索失败提示位（T-c08；US-CLI-76；§8.12 检索失败显式化）：
// 回复侧暴露知识库检索失败＋「重试检索」入口（不沿用官方记日志继续）；
// 普通故障可重试且不阻断主流程；耗尽/鉴权拒绝为消费硬边界——fatal 态
// 停止后续调用提示（重试须重新校验，US-CLI-46）。rerank 失败保向量序并标注。
// Chat 页消费待泳道 a 并回后由统筹接线（本组件为独立承载位）。

import {Alert, Button, Space} from "antd";

export interface RetrievalFailureProps {
  code: string;
  detail: string;
  retryable: boolean;
  onRetry?: () => void;
}

export function RetrievalFailureNotice({code, detail, retryable, onRetry}: RetrievalFailureProps) {
  const fatal = !retryable;
  return (
    <Alert
      type={fatal ? "error" : "warning"}
      showIcon
      message={fatal ? "知识库检索已停止后续调用" : "知识库检索失败"}
      description={
        <Space direction="vertical" size={4}>
          <span>
            {fatal
              ? "余额/额度耗尽或鉴权拒绝（按消费硬边界停链）：重试前须重新校验额度与授权。"
              : `${detail}（主流程回复不受阻断，可重试检索）`}
          </span>
          {retryable && onRetry && (
            <Button size="small" onClick={onRetry} data-testid="retry-retrieval">
              重试检索
            </Button>
          )}
          <span style={{fontSize: 12, opacity: 0.7}}>分型：{code}</span>
        </Space>
      }
    />
  );
}

export function RerankFailureNotice() {
  return (
    <Alert
      type="info"
      showIcon
      message="重排失败：已保留向量序结果并标注（best-effort 口径）"
    />
  );
}
