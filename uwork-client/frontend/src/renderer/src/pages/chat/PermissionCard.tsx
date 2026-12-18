/** 权限卡（聊天窗口重设计 §10.5；2026-12-06 权限契约整改改为逐卡独立提交）。

- 同一 reply 的多个 ASKING 请求各渲染一张独立卡：标题、风险/范围、脱敏摘要、「拒绝」
  「允许一次」（红色主按钮）；携官方建议规则时增「总是允许」（规则沉淀由官方引擎承担）；
  hard deny（state=denied）只读展示「策略已拒绝」；
- 单卡决定即独立 onSubmit（单元素 decisions）：官方部分确认合法（只拒多余 id），未提交的
  ASKING 由官方再挂起、其余卡保持可操作；单卡在途锁按卡片完整身份只防本卡重复点击；
- 面板头部保留「打断」入口；新请求集合到达不重置在途锁；
- 输入中不抢焦点：仅空闲时聚焦首个决策按钮；原始工具名/长输入不出 renderer（安全摘要直用投影字段）；
- 等待名额的请求保留按该请求的「重试」入口（复用发起时同一组决定），重试在途禁用。
*/

import { useEffect, useRef, useState } from "react";
import { Button, Typography } from "antd";
import { StopOutlined } from "@ant-design/icons";
import type { PermissionBlock, SuggestedPermissionRule } from "./UWorkChatProvider";
import type { PermissionDecisionInput } from "./model";

/** 权限决定（内核 PermissionDecisionInput 同形；rules 仅「总是允许」携带，
 * 每项为官方 PermissionRule 四字段——内核直入 ConfirmResult.rules 不再造数）。 */
export interface PermissionDecision extends PermissionDecisionInput {
  rules?: SuggestedPermissionRule[];
}

/** 被点卡片的完整身份：路由、已提交键与在途锁都按它区分，跨会话同组合不串。 */
export interface PermissionCardTarget {
  replyId: string;
  permissionRequestId: string;
  worker?: { session_id: string; agent_id: string };
}

/** 权限卡条目：卡片的 reply 身份＋权限块（子 Agent 卡另由块携带 worker 来源）。 */
export interface PermissionCardEntry {
  replyId: string;
  block: PermissionBlock;
}

export function permissionTargetOf(entry: PermissionCardEntry): PermissionCardTarget {
  const source = entry.block.source_subagent;
  return {
    replyId: entry.replyId,
    permissionRequestId: entry.block.permission_request_id,
    ...(source !== undefined
      ? { worker: { session_id: source.session_id, agent_id: source.agent_id } }
      : {}),
  };
}

export function permissionTargetKey(target: PermissionCardTarget): string {
  return JSON.stringify([
    target.worker?.session_id ?? "",
    target.worker?.agent_id ?? "",
    target.replyId,
    target.permissionRequestId,
  ]);
}

export interface PermissionCardProps {
  /** 待决权限请求条目（调用方过滤出 pending/submitting/denied）。 */
  entries: PermissionCardEntry[];
  /** 单卡提交：decisions 之外携带被点卡片的完整身份（target）。 */
  onSubmit: (decisions: PermissionDecision[], target: PermissionCardTarget) => Promise<void> | void;
  onInterrupt?: () => void;
  /** 等待名额的请求身份键集合（卡面保留重试入口）。 */
  waitingAdmission?: ReadonlySet<string>;
  /** 重试在途的请求身份键集合（对应卡重试按钮禁用）。 */
  retryingAdmission?: ReadonlySet<string>;
  onRetryAdmission?: (target: PermissionCardTarget) => void;
}

export function PermissionCard({
  entries, onSubmit, onInterrupt, waitingAdmission, retryingAdmission, onRetryAdmission,
}: PermissionCardProps) {
  const pending = entries.filter(({ block }) => (
    block.state === "pending" || block.state === "submitting" || block.state === "denied"
  ));
  /** 单卡在途锁（完整卡片身份 → 提交未结算）：只锁本卡，其余卡不等整包。 */
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(new Set());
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

  const decide = (entry: PermissionCardEntry, confirmed: boolean, rules?: SuggestedPermissionRule[]): void => {
    const target = permissionTargetOf(entry);
    const key = permissionTargetKey(target);
    if (entry.block.state !== "pending" || inFlight.has(key)) return;
    setInFlight((prev) => new Set(prev).add(key));
    void Promise.resolve(onSubmit([{
      tool_call_id: entry.block.tool_call_id,
      request_digest: entry.block.request_digest,
      confirmed,
      ...(rules !== undefined && rules.length > 0 ? { rules } : {}),
    }], target)).catch(() => undefined).finally(() => {
      setInFlight((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    });
  };

  if (pending.length === 0) return null;
  return (
    <section ref={rootRef} className="uw-permission-group" aria-label="权限确认" data-count={pending.length}>
      <div className="uw-permission-group-head">
        <Typography.Text strong>需要你的确认（{pending.length} 项工具请求）</Typography.Text>
        {onInterrupt !== undefined && (
          <Button size="small" type="text" className="uw-permission-interrupt"
            icon={<StopOutlined />} aria-label="打断当前轮" onClick={onInterrupt}>
            打断
          </Button>
        )}
      </div>
      <div className="uw-permission-cards">
        {pending.map((entry) => {
          const { block } = entry;
          const target = permissionTargetOf(entry);
          const key = permissionTargetKey(target);
          const readOnly = block.state === "submitting" || inFlight.has(key);
          const awaitingAdmission = waitingAdmission?.has(key) === true;
          const retrying = retryingAdmission?.has(key) === true;
          return (
            <article key={key} className="uw-permission-item"
              data-state={block.state} aria-label={`权限请求 ${block.title !== "" ? block.title : "工具请求"}`}>
              <div className="uw-permission-item-head">
                <div className="uw-permission-item-title">
                  <Typography.Text strong>{block.title !== "" ? block.title : "工具请求"}</Typography.Text>
                  {block.source_subagent !== undefined && (
                    <span className="uw-hitl-source">
                      子 Agent · {block.source_subagent.agent_name !== "" ? block.source_subagent.agent_name : "子 Agent"}
                    </span>
                  )}
                </div>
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
              ) : awaitingAdmission ? (
                <>
                  <Typography.Text type="secondary" role="status">等待可用名额，决定尚未送达</Typography.Text>
                  <div className="uw-permission-actions">
                    <Button
                      size="small"
                      type="primary"
                      className="uw-permission-retry"
                      aria-label="重试"
                      disabled={retrying || readOnly}
                      onClick={() => onRetryAdmission?.(target)}
                    >
                      重试
                    </Button>
                  </div>
                </>
              ) : readOnly ? (
                <Typography.Text type="secondary" role="status">决定已派发，等待执行确认…</Typography.Text>
              ) : (
                <div className="uw-permission-actions">
                  <Button
                    size="small"
                    className="uw-permission-reject"
                    aria-label={`拒绝 ${block.title}`}
                    onClick={() => decide(entry, false)}
                  >
                    拒绝
                  </Button>
                  {block.suggested_rules !== undefined && block.suggested_rules.length > 0 && (
                    // 「总是允许」沉淀官方建议规则（会话级 PermissionEngine 持久），同类调用不再询问
                    <Button
                      size="small"
                      className="uw-permission-always"
                      aria-label={`总是允许 ${block.title}`}
                      onClick={() => decide(entry, true, block.suggested_rules)}
                    >
                      总是允许
                    </Button>
                  )}
                  <Button
                    size="small"
                    type="primary"
                    className="uw-permission-allow"
                    aria-label={`允许一次 ${block.title}`}
                    onClick={() => decide(entry, true)}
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
