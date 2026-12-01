/** 权限卡（聊天窗口重设计 §10.5；2026-12-01 整改轮改版为逐请求独立卡）。

- 同一 reply 的多个 ASKING 请求各渲染一张独立卡：标题、风险/范围、脱敏摘要、两键
  「拒绝」「允许一次」（允许一次为红色主按钮）；hard deny（state=denied）只读展示「策略已拒绝」；
- 逐卡点击只记本地决定；**全部卡决定完成后一次 onSubmit(整包 decisions)**——官方 resume
  协议整包原子校验，严禁逐卡部分集合发送（409）；
- 面板头部保留权威 expires_at（存在时）与「打断」入口；submitting 防重；新请求集合重置本地决定；
- 输入中不抢焦点：仅空闲时聚焦首个决策按钮；原始工具名/长输入不出 renderer（安全摘要直用投影字段）。
*/

import { useEffect, useRef, useState } from "react";
import { Button, Typography } from "antd";
import { StopOutlined } from "@ant-design/icons";
import type { PermissionBlock } from "./UWorkChatProvider";
import type { PermissionDecisionInput } from "./model";

export interface PermissionCardProps {
  /** 同一 reply 的权限请求块（调用方过滤出 pending/submitting/denied）。 */
  blocks: PermissionBlock[];
  /** 提交进行中（resume 已派发，防重复）。 */
  submitting?: boolean;
  onSubmit: (decisions: PermissionDecisionInput[]) => Promise<void> | void;
  onInterrupt?: () => void;
}

export function PermissionCard({ blocks, submitting = false, onSubmit, onInterrupt }: PermissionCardProps) {
  const pending = blocks.filter((block) => (
    block.state === "pending" || block.state === "submitting" || block.state === "denied"
  ));
  const awaiting = pending.filter((block) => block.state === "pending");
  // 请求集合变化（同轮补发新请求/上一组收口）即重置本地决定与提交锁
  const requestKey = pending.map((block) => block.permission_request_id).join(",");
  const [decisions, setDecisions] = useState<Record<string, boolean>>({});
  const [fired, setFired] = useState(false);
  const rootRef = useRef<HTMLElement | null>(null);
  const idleFocusTimer = useRef<number | null>(null);

  useEffect(() => {
    setDecisions({});
    setFired(false);
  }, [requestKey]);

  // 空闲时聚焦首个决策按钮（hard deny 卡无按钮，DOM 查询天然跳过；复审 P2-1）；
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

  const expiresAt = pending.find((block) => block.expires_at !== null)?.expires_at ?? null;

  const decide = (block: PermissionBlock, confirmed: boolean): void => {
    if (submitting || fired) return;
    const next = { ...decisions, [block.tool_call_id]: confirmed };
    setDecisions(next);
    if (!awaiting.every((item) => typeof next[item.tool_call_id] === "boolean")) return;
    // 全部卡决定完成：整包一次 resume（官方原子校验；逐卡部分集合会 409）
    setFired(true);
    void Promise.resolve(onSubmit(awaiting.map((item) => ({
      tool_call_id: item.tool_call_id,
      request_digest: item.request_digest,
      confirmed: next[item.tool_call_id] === true,
    })))).finally(() => setFired(false));
  };

  if (pending.length === 0) return null;
  return (
    <section ref={rootRef} className="uw-permission-group" aria-label="权限确认" data-count={pending.length}>
      <div className="uw-permission-group-head">
        <Typography.Text strong>需要你的确认（{pending.length} 项工具请求）</Typography.Text>
        {expiresAt !== null && (
          <Typography.Text type="secondary" className="uw-permission-expire">
            到期：{new Date(expiresAt).toLocaleTimeString()}
          </Typography.Text>
        )}
        {onInterrupt !== undefined && (
          <Button size="small" type="text" className="uw-permission-interrupt"
            icon={<StopOutlined />} aria-label="打断当前轮" onClick={onInterrupt}>
            打断
          </Button>
        )}
      </div>
      <div className="uw-permission-cards">
        {pending.map((block) => {
          const decided = decisions[block.tool_call_id];
          const readOnly = submitting || block.state === "submitting" || fired;
          return (
            <article key={block.permission_request_id} className="uw-permission-item"
              data-state={block.state} aria-label={`权限请求 ${block.title !== "" ? block.title : "工具请求"}`}>
              <div className="uw-permission-item-head">
                <Typography.Text strong>{block.title !== "" ? block.title : "工具请求"}</Typography.Text>
                <Typography.Text type="secondary">
                  {block.risk !== "" ? block.risk : "按工具默认策略执行"}
                </Typography.Text>
              </div>
              <Typography.Text type="secondary" className="uw-permission-summary">
                {block.summary !== "" ? block.summary : "（无参数）"} · 范围：{block.scope !== "" ? block.scope : "本次"}
              </Typography.Text>
              {block.state === "denied" ? (
                // hard deny：只读展示策略拒绝，不提供允许动作
                <Typography.Text type="warning" role="status">策略已拒绝</Typography.Text>
              ) : readOnly ? (
                <Typography.Text type="secondary" role="status">决定已派发，等待执行确认…</Typography.Text>
              ) : (
                <div className="uw-permission-actions">
                  <Button
                    size="small"
                    className={`uw-permission-reject${decided === false ? " is-selected" : ""}`}
                    aria-pressed={decided === false ? true : undefined}
                    aria-label={`拒绝 ${block.title}`}
                    onClick={() => decide(block, false)}
                  >
                    拒绝
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    className="uw-permission-allow"
                    aria-pressed={decided === true ? true : undefined}
                    aria-label={`允许一次 ${block.title}`}
                    onClick={() => decide(block, true)}
                  >
                    允许一次
                  </Button>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
