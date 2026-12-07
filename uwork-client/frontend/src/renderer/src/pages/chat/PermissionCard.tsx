/** 权限卡（聊天窗口重设计 §10.5；2026-12-06 权限契约整改改为逐卡独立提交）。

- 同一 reply 的多个 ASKING 请求各渲染一张独立卡：标题、风险/范围、脱敏摘要、「拒绝」
  「允许一次」（红色主按钮）；携官方建议规则时增「总是允许」（规则沉淀由官方引擎承担）；
  hard deny（state=denied）只读展示「策略已拒绝」；
- 单卡决定即独立 onSubmit（单元素 decisions）：官方部分确认合法（只拒多余 id），未提交的
  ASKING 由官方再挂起、其余卡保持可操作；单卡在途锁只防本卡重复点击；
- 面板头部保留权威 expires_at（存在时）与「打断」入口；新请求集合到达不重置在途锁；
- 输入中不抢焦点：仅空闲时聚焦首个决策按钮；原始工具名/长输入不出 renderer（安全摘要直用投影字段）。
*/

import { useEffect, useRef, useState } from "react";
import { Button, Typography } from "antd";
import { StopOutlined } from "@ant-design/icons";
import type { PermissionBlock, SuggestedPermissionRule } from "./UWorkChatProvider";
import type { PermissionDecisionInput } from "./model";
import { parseTimestamp } from "../../format/datetime";

/** 权限决定（内核 PermissionDecisionInput 同形；rules 仅「总是允许」携带，
 * 每项为官方 PermissionRule 四字段——内核直入 ConfirmResult.rules 不再造数）。 */
export interface PermissionDecision extends PermissionDecisionInput {
  rules?: SuggestedPermissionRule[];
}

export interface PermissionCardProps {
  /** 同一 reply 的权限请求块（调用方过滤出 pending/submitting/denied）。 */
  blocks: PermissionBlock[];
  onSubmit: (decisions: PermissionDecision[]) => Promise<void> | void;
  onInterrupt?: () => void;
}

export function PermissionCard({ blocks, onSubmit, onInterrupt }: PermissionCardProps) {
  const pending = blocks.filter((block) => (
    block.state === "pending" || block.state === "submitting" || block.state === "denied"
  ));
  /** 单卡在途锁（tool_call_id → 提交未结算）：只锁本卡，其余卡不等整包。 */
  const [inFlight, setInFlight] = useState<Record<string, boolean>>({});
  const rootRef = useRef<HTMLElement | null>(null);
  const idleFocusTimer = useRef<number | null>(null);

  // 空闲时聚焦首个决策按钮（hard deny 卡无按钮，DOM 查询天然跳过；复审 P2-1）；
  // 输入中不抢焦点（document.activeElement 在输入类元素/组合输入时不聚焦）
  useEffect(() => {
    if (pending.length === 0) return;
    idleFocusTimer.current = window.setTimeout(() => {
      const active = document.activeElement;
      const busy = active instanceof HTMLElement
        && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable);
      if (!busy) rootRef.current?.querySelector<HTMLButtonElement>(".uw-permission-actions button")?.focus();
    }, 300);
    return () => {
      if (idleFocusTimer.current !== null) clearTimeout(idleFocusTimer.current);
    };
  }, [pending.length]);

  const expiresAt = pending.find((block) => block.expires_at !== null)?.expires_at ?? null;

  const decide = (block: PermissionBlock, confirmed: boolean, rules?: SuggestedPermissionRule[]): void => {
    if (block.state !== "pending" || inFlight[block.tool_call_id] === true) return;
    setInFlight((prev) => ({ ...prev, [block.tool_call_id]: true }));
    void Promise.resolve(onSubmit([{
      tool_call_id: block.tool_call_id,
      request_digest: block.request_digest,
      confirmed,
      ...(rules !== undefined && rules.length > 0 ? { rules } : {}),
    }])).catch(() => undefined).finally(() => {
      setInFlight((prev) => {
        const next = { ...prev };
        delete next[block.tool_call_id];
        return next;
      });
    });
  };

  if (pending.length === 0) return null;
  return (
    <section ref={rootRef} className="uw-permission-group" aria-label="权限确认" data-count={pending.length}>
      <div className="uw-permission-group-head">
        <Typography.Text strong>需要你的确认（{pending.length} 项工具请求）</Typography.Text>
        {expiresAt !== null && (
          <Typography.Text type="secondary" className="uw-permission-expire">
            到期：{parseTimestamp(expiresAt)?.toLocaleTimeString()}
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
          const readOnly = block.state === "submitting" || inFlight[block.tool_call_id] === true;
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
                    className="uw-permission-reject"
                    aria-label={`拒绝 ${block.title}`}
                    onClick={() => decide(block, false)}
                  >
                    拒绝
                  </Button>
                  {block.suggested_rules !== undefined && block.suggested_rules.length > 0 && (
                    // 「总是允许」沉淀官方建议规则（会话级 PermissionEngine 持久），同类调用不再询问
                    <Button
                      size="small"
                      className="uw-permission-always"
                      aria-label={`总是允许 ${block.title}`}
                      onClick={() => decide(block, true, block.suggested_rules)}
                    >
                      总是允许
                    </Button>
                  )}
                  <Button
                    size="small"
                    type="primary"
                    className="uw-permission-allow"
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