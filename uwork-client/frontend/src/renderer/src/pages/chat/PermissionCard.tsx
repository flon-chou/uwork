/** 权限卡（聊天窗口重设计 Task 12；计划 §14 Step4；设计 §10.5/§18）。

- 同一 reply 的多个 ASKING 请求渲染为一个面板：逐工具选择，只有一次「提交决定」；
- 动作仅「本次允许/拒绝/打断」；hard deny（state=denied）不显示允许；
- 默认仅本次，official rules 恒空不出 renderer；
- 输入中不抢焦点：仅空闲（无活跃输入焦点）时聚焦首个决策按钮；提交后焦点回原处；
- 仅权威 expires_at 存在时显示到期；原始工具名/长输入不出 renderer（安全摘要直用投影字段）。
*/

import { useEffect, useRef, useState } from "react";
import { Button, Typography } from "antd";
import { StopOutlined } from "@ant-design/icons";
import type { PermissionBlock } from "./UWorkChatProvider";
import type { PermissionDecisionInput } from "./model";

export interface PermissionCardProps {
  /** 同一 reply 的权限请求块（调用方过滤出 pending/submitting）。 */
  blocks: PermissionBlock[];
  /** 提交进行中（resume 已派发，防重复）。 */
  submitting?: boolean;
  onSubmit: (decisions: PermissionDecisionInput[]) => Promise<void> | void;
  onInterrupt?: () => void;
}

/** hard deny 判定：投影 state=denied 时只提供拒绝（§13.2 hard deny 优先）。 */
function allowsConfirm(block: PermissionBlock): boolean {
  return block.state !== "denied";
}

export function PermissionCard({ blocks, submitting = false, onSubmit, onInterrupt }: PermissionCardProps) {
  const pending = blocks.filter((block) => (
    block.state === "pending" || block.state === "submitting" || block.state === "denied"
  ));
  const [decisions, setDecisions] = useState<Record<string, boolean>>({});
  const rootRef = useRef<HTMLElement | null>(null);
  const idleFocusTimer = useRef<number | null>(null);

  // 空闲时聚焦面板内首个决策按钮（hard deny 块无按钮，DOM 查询天然跳过；复审 P2-1）；
  // 输入中不抢焦点（document.activeElement 在输入类元素/组合输入时不聚焦）
  useEffect(() => {
    if (pending.length === 0 || submitting) return;
    idleFocusTimer.current = window.setTimeout(() => {
      const active = document.activeElement;
      const busy = active instanceof HTMLElement
        && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable);
      if (!busy) rootRef.current?.querySelector<HTMLButtonElement>(".uw-permission-actions button")?.focus();
    }, 300);
    return () => {
      if (idleFocusTimer.current !== null) clearTimeout(idleFocusTimer.current);
    };
  }, [pending.length, submitting]);

  const awaiting = pending.filter((block) => block.state === "pending");
  const allDecided = awaiting.length > 0 && awaiting.every((block) => typeof decisions[block.tool_call_id] === "boolean");
  const expiresAt = pending.find((block) => block.expires_at !== null)?.expires_at ?? null;

  const submit = async (): Promise<void> => {
    if (!allDecided || submitting) return;
    await onSubmit(awaiting.map((block) => ({
      tool_call_id: block.tool_call_id,
      request_digest: block.request_digest,
      confirmed: decisions[block.tool_call_id] === true,
    })));
  };

  if (pending.length === 0) return null;
  return (
    <section ref={rootRef} className="uw-permission-card" aria-label="权限确认" data-count={pending.length}>
      <div className="uw-permission-card-head">
        <Typography.Text strong>需要你的确认（{pending.length} 项工具请求）</Typography.Text>
        {expiresAt !== null && (
          <Typography.Text type="secondary" className="uw-permission-expire">
            到期：{new Date(expiresAt).toLocaleTimeString()}
          </Typography.Text>
        )}
      </div>
      <ul className="uw-permission-list">
        {pending.map((block) => (
          <li key={block.permission_request_id} className="uw-permission-item" data-state={block.state}>
            <div className="uw-permission-item-head">
              <Typography.Text strong>{block.title !== "" ? block.title : "工具请求"}</Typography.Text>
              <Typography.Text type="secondary">{block.risk !== "" ? block.risk : "按工具默认策略执行"}</Typography.Text>
            </div>
            <Typography.Text type="secondary" className="uw-permission-summary">
              {block.summary !== "" ? block.summary : "（无参数）"} · 范围：{block.scope !== "" ? block.scope : "本次"}
            </Typography.Text>
            {submitting || block.state === "submitting" ? (
              <Typography.Text type="secondary" role="status">决定已派发，等待执行确认…</Typography.Text>
            ) : block.state === "denied" ? (
              // hard deny：只显示拒绝结果，无允许动作（§13.2 hard deny 优先）
              <Typography.Text type="warning" role="status">策略已拒绝该请求，无需决定</Typography.Text>
            ) : (
              <div className="uw-permission-actions">
                {allowsConfirm(block) && (
                  <Button
                    size="small"
                    type={decisions[block.tool_call_id] === true ? "primary" : "default"}
                    aria-label={`本次允许 ${block.title}`}
                    onClick={() => setDecisions((prev) => ({ ...prev, [block.tool_call_id]: true }))}
                  >
                    本次允许
                  </Button>
                )}
                <Button
                  size="small"
                  className={`uw-permission-reject${decisions[block.tool_call_id] === false ? " is-selected" : ""}`}
                  aria-pressed={decisions[block.tool_call_id] === false ? true : undefined}
                  aria-label={`拒绝 ${block.title}`}
                  onClick={() => setDecisions((prev) => ({ ...prev, [block.tool_call_id]: false }))}
                >
                  拒绝
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="uw-permission-card-foot">
        {/* 不用 loading 图标：图标 aria-label 会污染按钮可访问名；防重复由 disabled＋逐项「已派发」承担 */}
        <Button size="small" type="primary" disabled={!allDecided || submitting}
          onClick={() => void submit()}>
          提交决定
        </Button>
        {onInterrupt !== undefined && (
          <Button size="small" icon={<StopOutlined />} aria-label="打断当前轮" onClick={onInterrupt}>
            打断
          </Button>
        )}
      </div>
    </section>
  );
}
