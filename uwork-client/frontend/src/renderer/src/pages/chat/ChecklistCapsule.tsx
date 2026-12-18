/** 发送框上方进度胶囊（US-CLI-101）：内容宽度悬浮胶囊＋独立「执行清单」Popover 浮层。 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Popover, Tooltip } from "antd";
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  LoadingOutlined,
} from "@ant-design/icons";
import { checklistSummaryOf, type ChecklistItem } from "../../../../shared/chat-checklist";

const STATE_LABEL: Record<string, string> = {
  pending: "待开始",
  in_progress: "进行中",
  completed: "已完成",
};

/** 执行清单状态文案（胶囊浮层与任务监控区共用同一映射）。 */
export function checklistStateLabel(state: string): string {
  return STATE_LABEL[state] ?? state;
}

/** 执行清单状态图标（胶囊浮层与任务监控区共用同一映射：完成/进行中/待开始）。 */
export function checklistStateIcon(state: string): ReactNode {
  if (state === "completed") return <CheckCircleOutlined />;
  if (state === "in_progress") return <LoadingOutlined spin />;
  return <ClockCircleOutlined />;
}

export function ChecklistCapsule({ items }: { items: ChecklistItem[] }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelElement, setPanelElement] = useState<HTMLDivElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  /** AntD Portal 的全局 Esc 关闭也会在焦点已移走时触发：标记作用域外 Esc 以拒绝这次关闭；
   * 回调可能同步或延后到达，标记保持到被消费或下一次交互，不依赖同任务定时器。 */
  const escapeOutsideRef = useRef(false);
  const setPanelNode = useCallback((node: HTMLDivElement | null): void => {
    panelRef.current = node;
    if (node !== null) {
      setPanelElement(node);
      if (openRef.current) node.focus();
    }
  }, []);
  useEffect(() => {
    if (items.length === 0) setOpen(false);
  }, [items.length]);
  useEffect(() => {
    if (!open) return undefined;
    const focusPanel = (): void => { panelRef.current?.focus(); };
    focusPanel();
    const timer = window.setTimeout(focusPanel, 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") {
        // 新的按键交互属于新的关闭语义，不再沿用此前作用域外 Esc 的拦截
        escapeOutsideRef.current = false;
        return;
      }
      const panel = panelRef.current;
      const trigger = triggerRef.current;
      const target = event.target instanceof Node ? event.target : null;
      const active = document.activeElement;
      const inScope = (panel !== null && (
        (target !== null && panel.contains(target))
        || (active !== null && panel.contains(active))
      )) || (trigger !== null && (
        (target !== null && trigger.contains(target)) || active === trigger
      ));
      if (!inScope) {
        escapeOutsideRef.current = true;
        return;
      }
      escapeOutsideRef.current = false;
      setOpen(false);
      trigger?.focus();
    };
    const onPointerDown = (): void => { escapeOutsideRef.current = false; };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open]);
  // AntD Popover 容器硬编码 role="tooltip" 并把浮层 id 挂到触发器 aria-describedby；
  // 清单面板是具名对话型 region，不是 tooltip，打开期间剥掉这两个语义（防组件内部重渲染复写）。
  useEffect(() => {
    if (!open || panelElement === null || panelRef.current !== panelElement) return undefined;
    const trigger = triggerRef.current;
    const popup = panelElement.closest<HTMLElement>(".uw-checklist-popover-container");
    const normalize = (): void => {
      if (popup?.hasAttribute("role") === true) popup.removeAttribute("role");
      if (trigger?.hasAttribute("aria-describedby") === true) trigger.removeAttribute("aria-describedby");
    };
    normalize();
    const observer = new MutationObserver(normalize);
    if (popup !== null) observer.observe(popup, { attributes: true, attributeFilter: ["role"] });
    if (trigger !== null) observer.observe(trigger, { attributes: true, attributeFilter: ["aria-describedby"] });
    return () => observer.disconnect();
  }, [open, panelElement]);
  if (items.length === 0) return null;
  const summary = checklistSummaryOf(items);
  const allDone = summary.total > 0 && summary.done === summary.total;
  const headerState = allDone
    ? "completed"
    : items.some((item) => item.state === "in_progress")
      ? "in_progress"
      : "pending";
  const byId = new Map(items.map((item) => [item.id, item]));
  const nameOf = (id: string): string => byId.get(id)?.subject ?? id;
  const panel = (
    <div
      ref={setPanelNode}
      className="uw-checklist-panel"
      role={open ? "region" : undefined}
      aria-label={open ? "执行清单" : undefined}
      tabIndex={open ? 0 : undefined}
      hidden={!open}
    >
      <div className="uw-checklist-panel-head">
        <span className="uw-checklist-panel-title">执行清单</span>
        <span className="uw-checklist-panel-count">已完成 {summary.done}/{summary.total}</span>
      </div>
      <ul className="uw-checklist-panel-items">
        {items.map((item) => {
          const activeBlockers = item.state === "completed"
            ? []
            : item.blocked_by
              .filter((id) => byId.get(id)?.state !== "completed")
              .map(nameOf);
          const blockerSummary = activeBlockers.join("、");
          const subject = (
            <span
              className="uw-checklist-panel-subject"
              title={item.subject}
              {...(activeBlockers.length > 0 ? { tabIndex: 0 } : {})}
            >
              {item.subject}
            </span>
          );
          return (
            <li
              key={item.id}
              className="uw-checklist-panel-item"
              data-state={item.state}
              aria-label={`${checklistStateLabel(item.state)}：${item.subject}`}
            >
              <span className="uw-checklist-panel-icon" aria-hidden="true">{checklistStateIcon(item.state)}</span>
              <span className="uw-checklist-panel-body">
                {activeBlockers.length > 0 ? (
                  <Tooltip title={`等待：${blockerSummary}`} trigger={["hover", "focus"]}>
                    {subject}
                  </Tooltip>
                ) : subject}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
  return (
    <div className="uw-checklist-slot">
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (!next && escapeOutsideRef.current) {
            escapeOutsideRef.current = false;
            return;
          }
          escapeOutsideRef.current = false;
          setOpen(next);
        }}
        trigger="click"
        placement="top"
        arrow={false}
        destroyOnHidden
        classNames={{
          root: `uw-checklist-popover${open ? "" : " is-closed"}`,
          container: "uw-checklist-popover-container",
          content: "uw-checklist-popover-content",
        }}
        content={panel}
      >
        <button
          ref={triggerRef}
          type="button"
          className={`uw-checklist-capsule${allDone ? " is-complete" : ""}`}
          data-state={headerState}
          aria-label="查看执行清单"
        >
          <span className="uw-checklist-capsule-icon" aria-hidden="true">
            {checklistStateIcon(headerState)}
          </span>
          <span className="uw-checklist-capsule-count">
            已完成 <strong className="uw-checklist-capsule-done">{summary.done}</strong>
            <span className="uw-checklist-capsule-total">/{summary.total}</span>
          </span>
          {summary.current !== null && (
            <>
              <span className="uw-checklist-capsule-sep" aria-hidden="true">·</span>
              <span className="uw-checklist-capsule-current" title={summary.current}>
                {summary.current}
              </span>
            </>
          )}
        </button>
      </Popover>
    </div>
  );
}
