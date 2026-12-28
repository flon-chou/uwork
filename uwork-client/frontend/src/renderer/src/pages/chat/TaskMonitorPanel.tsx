// 当前任务监控（US-CLI-71/60；software-design §8.16.4/§8.18）：唯一聊天状态的只读派生视图。
// 恒为会话任务整体（聚合全部轮的能力/产物/来源并集，稳定 ID 去重），不提供轮次选择、
// 不展示调用时间线与能力装配/调用状态（2026-12-07 走查；2026-12-25 例外：能力区对应能力之后显示降级告警 icon）；不另订阅 SSE、不建 store。
// 2026-12-18 走查：「产物」前新增「执行清单」（同源 chat.checklist）与「子 Agent」（团队全部成员）两区，
// 无数据的区不出现；有清单或团队时不显示「暂无当前任务记录」空态。
import { useMemo } from "react";
import { Empty, Tooltip, Typography } from "antd";
import {
  ExclamationCircleOutlined, FileTextOutlined, FolderOutlined, LinkOutlined,
} from "@ant-design/icons";
import type { MonitorResource, MonitorRound, TaskMonitor } from "../../../../shared/chat-capabilities";
import type { ChecklistItem } from "../../../../shared/chat-checklist";
import { CapabilityChip } from "../../components/CapabilityChip";
import { useAttachmentPanel } from "../../components/attachmentPanelStore";
import { checklistStateIcon, checklistStateLabel } from "./ChecklistCapsule";
import { subAgentMemberViews, type SubAgentMemberView } from "./subAgentModel";
import { useSubAgentState } from "./subAgentStore";
import { parseTimestamp } from "../../format/datetime";

/** 最新一轮（按 started_at 取最新；全部缺失时间时回落数组末位，兼容旧数据）。 */
export function latestRoundOf(rounds: MonitorRound[]): MonitorRound | undefined {
  let latest: MonitorRound | undefined;
  let latestMs: number | null = null;
  for (const round of rounds) {
    const parsed = typeof round.started_at === "string" ? parseTimestamp(round.started_at) : null;
    const ms = parsed !== null ? parsed.getTime() : null;
    if (ms !== null && (latestMs === null || ms >= latestMs)) {
      latest = round;
      latestMs = ms;
    }
  }
  return latestMs === null ? rounds[rounds.length - 1] : latest;
}

/** 最新一轮中本轮引入且降级的能力（capability_id → 原因）；未引用能力不告警，原因缺失回落通用文案。 */
export function degradedReasonsOf(rounds: MonitorRound[]): Map<string, string> {
  const latest = latestRoundOf(rounds);
  const reasons = new Map<string, string>();
  if (latest?.monitor == null) return reasons;
  const introduced = new Set(
    latest.monitor.capability_references.map((ref) => ref.capability_id),
  );
  for (const item of latest.monitor.capabilities) {
    if (item.assembly !== "degraded" || !introduced.has(item.capability_id)) continue;
    reasons.set(item.capability_id, item.error_detail || "连接器本轮不可用");
  }
  return reasons;
}

export interface AggregatedMonitor {
  hasData: boolean;
  references: TaskMonitor["capability_references"];
  resources: MonitorResource[];
  missingRounds: number;
}

/** 会话整体聚合（§8.16.4）：能力引用与产物/来源并集；稳定 ID 去重。 */
export function aggregateMonitors(rounds: MonitorRound[]): AggregatedMonitor {
  const references = new Map<string, TaskMonitor["capability_references"][number]>();
  const resources = new Map<string, MonitorResource>();
  let hasData = false;
  let missingRounds = 0;

  for (const round of rounds) {
    const monitor = round.monitor;
    if (monitor === null) {
      missingRounds += 1;
      continue;
    }
    hasData = true;
    for (const ref of monitor.capability_references) references.set(ref.capability_id, ref);
    for (const resource of monitor.resources) {
      resources.set(`${resource.role}:${resource.resource_id}`, resource);
    }
  }

  return {
    hasData,
    references: [...references.values()],
    resources: [...resources.values()],
    missingRounds,
  };
}

function ResourceRow({ resource, onOpen, onImportDraft }: {
  resource: MonitorResource;
  onOpen: (resource: MonitorResource) => void;
  onImportDraft?: (resource: MonitorResource) => void;
}) {
  if (resource.entry_kind === "website") {
    const openable = resource.url !== undefined;
    const row = (
      <button
        type="button"
        className="uw-monitor-row"
        disabled={!openable}
        onClick={() => onOpen(resource)}
        aria-label={openable ? `打开网页 ${resource.title}` : `${resource.title}，不可打开`}
      >
        <LinkOutlined aria-hidden="true" />
        <span className="uw-monitor-row-name">{resource.title}</span>
        {!openable && <span className="uw-monitor-row-note">不可打开</span>}
      </button>
    );
    return openable
      ? <Tooltip title={resource.url} placement="left" trigger={["hover", "focus"]}>{row}</Tooltip>
      : row;
  }
  if (resource.entry_kind === "directory") {
    const openButton = (
      <button type="button" className="uw-monitor-row" onClick={() => onOpen(resource)}>
        <FolderOutlined aria-hidden="true" />
        <span className="uw-monitor-row-name">{resource.title}</span>
        <span className="uw-monitor-row-note">文件夹</span>
      </button>
    );
    const canImport = resource.role === "output" && resource.attachment_id !== undefined
      && onImportDraft !== undefined;
    if (!canImport) return openButton;
    return (
      <div className="uw-monitor-resource-actions">
        {openButton}
        <button type="button" className="uw-monitor-import"
          onClick={() => onImportDraft(resource)}>
          导入此草稿
        </button>
      </div>
    );
  }
  return (
    <button type="button" className="uw-monitor-row" onClick={() => onOpen(resource)} title={resource.title}>
      <FileTextOutlined aria-hidden="true" />
      <span className="uw-monitor-row-name">{resource.title}</span>
    </button>
  );
}

/** 执行清单区（与胶囊同源状态图标/语义色；subject 两行省略且 title 可达全文）。 */
function ChecklistZone({ items }: { items: ChecklistItem[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-label="执行清单">
      <Typography.Text type="secondary" className="uw-monitor-zone-title">执行清单</Typography.Text>
      <ul className="uw-monitor-checklist">
        {items.map((item) => (
          <li
            key={item.id}
            className="uw-monitor-checklist-item"
            data-state={item.state}
            aria-label={`${checklistStateLabel(item.state)}：${item.subject}`}
          >
            <span className="uw-monitor-checklist-icon" aria-hidden="true">
              {checklistStateIcon(item.state)}
            </span>
            <span className="uw-monitor-checklist-subject" title={item.subject}>{item.subject}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 子 Agent 区：团队全部成员（状态点＋名称＋角色展示标签＋状态文案），整行为按钮开成员标签。 */
function SubAgentZone({ members, onOpenSubAgent }: {
  members: SubAgentMemberView[];
  onOpenSubAgent: (member: SubAgentMemberView) => void;
}) {
  if (members.length === 0) return null;
  return (
    <section aria-label="子 Agent">
      <Typography.Text type="secondary" className="uw-monitor-zone-title">子 Agent</Typography.Text>
      <div className="uw-monitor-subagents">
        {members.map((member) => {
          const name = member.name !== "" ? member.name : "子 Agent";
          return (
            <button
              key={member.session_id}
              type="button"
              className="uw-monitor-row uw-monitor-subagent"
              aria-label={`查看子 Agent ${name} 详情，${member.roleLabel}，${member.statusLabel}`}
              onClick={() => onOpenSubAgent(member)}
            >
              <span className={`uw-subagent-status-dot is-${member.statusTone}`} aria-hidden="true" />
              <span className="uw-monitor-row-name">{name}</span>
              <span className="uw-monitor-row-note">{member.roleLabel}</span>
              <span className="uw-monitor-row-note">{member.statusLabel}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function MonitorSections({ hasMonitorData, references, resources, degradedReasons, onOpen, onImportDraft, checklist, members, onOpenSubAgent }: {
  hasMonitorData: boolean;
  references: TaskMonitor["capability_references"];
  resources: MonitorResource[];
  degradedReasons: Map<string, string>;
  onOpen: (resource: MonitorResource) => void;
  onImportDraft?: (resource: MonitorResource) => void;
  checklist: ChecklistItem[];
  members: SubAgentMemberView[];
  onOpenSubAgent: (member: SubAgentMemberView) => void;
}) {
  const outputs = resources.filter((item) => item.role === "output");
  const sources = resources.filter((item) => item.role === "source");
  return (
    <div className="uw-monitor-zones">
      <ChecklistZone items={checklist} />
      <SubAgentZone members={members} onOpenSubAgent={onOpenSubAgent} />
      {hasMonitorData && (
        <>
          <section aria-label="产物">
            <Typography.Text type="secondary" className="uw-monitor-zone-title">产物</Typography.Text>
            {outputs.length === 0
              ? <Typography.Text type="secondary" className="uw-monitor-empty">暂无已核验产物</Typography.Text>
              : outputs.map((resource) => (
                <ResourceRow key={`${resource.role}:${resource.resource_id}`} resource={resource}
                  onOpen={onOpen} onImportDraft={onImportDraft} />
              ))}
          </section>
          <section aria-label="能力">
            <Typography.Text type="secondary" className="uw-monitor-zone-title">能力</Typography.Text>
            {references.length === 0 && <Typography.Text type="secondary" className="uw-monitor-empty">未引用能力</Typography.Text>}
            <ul className="uw-monitor-list">
              {references.map((ref) => {
                const reason = degradedReasons.get(ref.capability_id);
                const name = ref.display_name || ref.capability_id;
                return (
                  <li key={ref.capability_id}>
                    <CapabilityChip kind={ref.kind} iconKey={ref.icon_key} name={name} />
                    {reason !== undefined && (
                      <Tooltip title={(
                        <div className="uw-monitor-alert-tip">{`${name}：${reason}`}</div>
                      )}>
                        <span
                          className="uw-monitor-alert"
                          role="img"
                          tabIndex={0}
                          aria-label={`连接器降级：${name}，${reason}`}
                        >
                          <ExclamationCircleOutlined aria-hidden="true" />
                        </span>
                      </Tooltip>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
          <section aria-label="来源">
            <Typography.Text type="secondary" className="uw-monitor-zone-title">来源</Typography.Text>
            {sources.length === 0 && <Typography.Text type="secondary" className="uw-monitor-empty">暂无已核验来源</Typography.Text>}
            {sources.map((resource) => (
              <ResourceRow key={`${resource.role}:${resource.resource_id}`} resource={resource} onOpen={onOpen} />
            ))}
          </section>
        </>
      )}
    </div>
  );
}

export function TaskMonitorPanel({ rounds, loading, error, checklist = [], onRetry, onOpen, onImportDraft }: {
  rounds: MonitorRound[];
  loading: boolean;
  error: boolean;
  /** 本会话执行清单（与进度胶囊同源 `chat.checklist`）；无数据不出区。 */
  checklist?: ChecklistItem[];
  onRetry: () => void;
  onOpen: (resource: MonitorResource) => void;
  /** 产物卡「导入此草稿」入口（输出目录草稿→导入桥）；缺省不显示。 */
  onImportDraft?: (resource: MonitorResource) => void;
}) {
  const aggregate = aggregateMonitors(rounds);
  const degradedReasons = degradedReasonsOf(rounds);
  const subAgentState = useSubAgentState();
  const { openSubAgentTab } = useAttachmentPanel();
  const members = useMemo(() => subAgentMemberViews(subAgentState), [subAgentState]);
  const hasChecklist = checklist.length > 0;
  const hasMembers = members.length > 0;
  const hasZones = aggregate.hasData || hasChecklist || hasMembers;
  const missingNote = aggregate.missingRounds > 0
    ? rounds.length === aggregate.missingRounds ? "历史任务未记录监控" : "部分历史任务未记录监控"
    : null;
  return (
    <aside className="uw-monitor" aria-label="当前任务监控">
      <div className="uw-monitor-head">
        <Typography.Text className="uw-monitor-title">当前任务</Typography.Text>
      </div>
      {loading && <Typography.Text type="secondary" role="status" className="uw-monitor-empty">监控加载中…</Typography.Text>}
      {error && (
        <div role="alert" className="uw-monitor-error">
          <Typography.Text type="danger">监控读取失败，已有内容保留</Typography.Text>
          <button type="button" className="uw-monitor-retry" onClick={onRetry}>重试</button>
        </div>
      )}
      {rounds.length === 0 && !loading && !error && !hasChecklist && !hasMembers && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          styles={{ image: { height: 40 } }}
          description={<span className="uw-monitor-empty">暂无当前任务记录</span>}
        />
      )}
      {missingNote !== null && (
        <Typography.Text type="secondary" className="uw-monitor-empty">{missingNote}</Typography.Text>
      )}
      {rounds.length > 0 && !aggregate.hasData && !loading && missingNote === null && !hasChecklist && !hasMembers && (
        <Typography.Text type="secondary" className="uw-monitor-empty">历史任务未记录监控</Typography.Text>
      )}
      {hasZones && (
        <MonitorSections
          hasMonitorData={aggregate.hasData}
          references={aggregate.references}
          resources={aggregate.resources}
          degradedReasons={degradedReasons}
          onOpen={onOpen}
          onImportDraft={onImportDraft}
          checklist={checklist}
          members={members}
          onOpenSubAgent={(member) => openSubAgentTab({
            sessionId: member.session_id,
            name: member.name,
          })}
        />
      )}
    </aside>
  );
}
