/** 轮次账本视图（聊天窗口重设计 Task 12；计划 §14 Step4；设计 §12.4）。

全状态弱文字（open/closing/closed/nonbillable/admission_rejected/syncing/error）＋精度
mixed 提示＋version_source 明示；无「消耗明细」链接（红线）；closing 可刷新由调用方传
onRefresh。终态信息在气泡内弱化呈现，不用 Alert。
*/

import { Button, Typography } from "antd";
import { ReloadOutlined } from "@ant-design/icons";
import type { RoundSummary } from "./model";

const AMOUNT_ZERO = /^(0|0\.0+)$/;

function amountText(value: string | number): string {
  if (AMOUNT_ZERO.test(String(value))) return "0";
  return String(value);
}

function statusText(summary: RoundSummary): string {
  switch (summary.status) {
    case "open": {
      const usage = summary.precision_summary === "unknown"
        ? "本轮用量统计中"
        : `本轮观测 ${amountText(summary.observed_credits)} 积分（${precisionText(summary.precision_summary)}）`;
      return `${usage} · 计费中`;
    }
    case "closing": return `本轮正在收尾，金额即将确定（${precisionText(summary.precision_summary)}）`;
    case "closed": return `本轮合计 ${amountText(summary.settled_credits)} 积分（${precisionText(summary.precision_summary)}）`;
    case "nonbillable": return "本轮不计费（自定义模型）";
    case "admission_rejected": return "本轮未获准入，无费用产生";
    case "syncing": return "正在核对云端账本，金额待确认";
    case "error": return "账本暂时无法读取，稍后自动重试";
    default: return "";
  }
}

function precisionText(precision: RoundSummary["precision_summary"]): string {
  switch (precision) {
    case "final": return "最终";
    case "estimated": return "估算";
    case "mixed": return "部分明细仍为估算";
    default: return "待统计";
  }
}

export function RoundSummaryView({ summary, onRefresh }: {
  summary: RoundSummary;
  onRefresh?: () => void;
}) {
  const source = summary.version_source === "cloud" ? "云端版本" : "本地版本";
  return (
    <div className="uw-round-summary" data-status={summary.status} role="status">
      <Typography.Text type="secondary" className="uw-round-summary-text">
        {statusText(summary)}
        <span className="uw-round-summary-source">（{source} #{summary.state_version}）</span>
      </Typography.Text>
      {summary.status === "closing" && onRefresh !== undefined && (
        <Button size="small" type="text" icon={<ReloadOutlined />} aria-label="刷新轮次状态"
          onClick={onRefresh} />
      )}
    </div>
  );
}
