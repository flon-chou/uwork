// 当前任务监控（US-CLI-71/60；software-design §8.16.4）：唯一聊天状态的只读派生视图。
// 默认视图＝会话任务整体（聚合全部轮的能力/产物/来源并集与调用时间线，稳定 ID 去重）；
// 轮选择降为可选下钻，不另订阅 SSE、不建 store。
import { Empty, Select, Typography } from "antd";
import { FileCard, Sources } from "@ant-design/x";
import { FolderOutlined, LinkOutlined } from "@ant-design/icons";
import type {
  AssembledCapability, CapabilityCall, MonitorResource, MonitorRound, TaskMonitor,
} from "../../../../shared/chat-capabilities";
import { CapabilityChip } from "../../components/CapabilityChip";

const AGGREGATE = "__all__";

export interface MonitorCallView {
  round: number;
  capability_name: string;
  tool_name: string;
  state: CapabilityCall["state"];
  executed: boolean;
}

export interface AggregatedMonitor {
  monitor: TaskMonitor | null;
  missingRounds: number;
  calls: MonitorCallView[];
}

const _ASSEMBLY_RANK: Record<AssembledCapability["assembly"], number> = {
  failed: 0, assembled: 1, loaded: 2,
};

/** 会话整体聚合（§8.16.4）：能力并集、产物/来源并集、调用时间线；稳定 ID 去重。 */
export function aggregateMonitors(rounds: MonitorRound[]): AggregatedMonitor {
  const references = new Map<string, TaskMonitor["capability_references"][number]>();
  const capabilities = new Map<string, AssembledCapability>();
  const resources = new Map<string, MonitorResource>();
  const coverage = new Map<string, TaskMonitor["coverage"][number]>();
  const calls: MonitorCallView[] = [];
  let missingRounds = 0;

  rounds.forEach((round, index) => {
    const monitor = round.monitor;
    if (monitor === null) {
      missingRounds += 1;
      return;
    }
    for (const ref of monitor.capability_references) references.set(ref.capability_id, ref);
    for (const capability of monitor.capabilities) {
      const old = capabilities.get(capability.capability_id);
      if (old === undefined) {
        capabilities.set(capability.capability_id, { ...capability, calls: [...capability.calls] });
      } else {
        const mergedCalls = new Map(old.calls.map((call) => [call.tool_call_id, call]));
        for (const call of capability.calls) mergedCalls.set(call.tool_call_id, call);
        capabilities.set(capability.capability_id, {
          ...capability,
          assembly: _ASSEMBLY_RANK[capability.assembly] >= _ASSEMBLY_RANK[old.assembly]
            ? capability.assembly : old.assembly,
          tools: [...new Set([...old.tools, ...capability.tools])],
          calls: [...mergedCalls.values()],
        });
      }
      for (const call of capability.calls) {
        calls.push({
          round: index + 1,
          capability_name: capability.display_name,
          tool_name: call.name,
          state: call.state,
          executed: call.executed,
        });
      }
    }
    for (const resource of monitor.resources) {
      resources.set(`${resource.role}:${resource.resource_id}`, resource);
    }
    for (const gap of monitor.coverage) coverage.set(gap.tool_call_id, gap);
  });

  const hasData = rounds.some((round) => round.monitor !== null);
  return {
    monitor: hasData ? {
      schema_version: 1,
      capability_references: [...references.values()],
      capabilities: [...capabilities.values()],
      resources: [...resources.values()],
      coverage: [...coverage.values()],
    } : null,
    missingRounds,
    calls,
  };
}

const CALL_STATE_LABELS: Record<CapabilityCall["state"], string> = {
  requested: "已请求",
  awaiting_permission: "等待确认",
  invoked: "执行中",
  succeeded: "成功",
  failed: "失败",
  denied: "拒绝",
  interrupted: "中断",
};

function ResourceRow({ resource, onOpen }: { resource: MonitorResource; onOpen: (resource: MonitorResource) => void }) {
  if (resource.entry_kind === "website") {
    return (
      <button type="button" className="uw-monitor-row" disabled={resource.url === undefined}
        onClick={() => onOpen(resource)} title={resource.url ?? "目标不可安全打开"}>
        <LinkOutlined aria-hidden="true" />
        <span className="uw-monitor-row-name">{resource.title}</span>
        {resource.url === undefined && <span className="uw-monitor-row-note">不可打开</span>}
      </button>
    );
  }
  if (resource.entry_kind === "directory") {
    return (
      <button type="button" className="uw-monitor-row" onClick={() => onOpen(resource)}>
        <FolderOutlined aria-hidden="true" />
        <span className="uw-monitor-row-name">{resource.title}</span>
        <span className="uw-monitor-row-note">文件夹</span>
      </button>
    );
  }
  return (
    <FileCard
      name={resource.title}
      onClick={() => onOpen(resource)}
    />
  );
}

function MonitorSections({ monitor, terminal, calls, onOpen }: {
  monitor: TaskMonitor;
  terminal: boolean;
  calls: MonitorCallView[];
  onOpen: (resource: MonitorResource) => void;
}) {
  const outputs = monitor.resources.filter((item) => item.role === "output");
  const sources = monitor.resources.filter((item) => item.role === "source");
  const webSources = sources.filter((item) => item.entry_kind === "website");
  const fileSources = sources.filter((item) => item.entry_kind !== "website");
  return (
    <div className="uw-monitor-zones">
      <section aria-label="产物">
        <Typography.Text type="secondary" className="uw-monitor-zone-title">产物</Typography.Text>
        {outputs.length === 0
          ? <Typography.Text type="secondary">暂无已核验产物</Typography.Text>
          : outputs.map((resource) => (
            <ResourceRow key={`${resource.role}:${resource.resource_id}`} resource={resource} onOpen={onOpen} />
          ))}
      </section>
      <section aria-label="能力">
        <Typography.Text type="secondary" className="uw-monitor-zone-title">能力</Typography.Text>
        {monitor.capability_references.length === 0 && <Typography.Text type="secondary">未引用能力</Typography.Text>}
        <ul className="uw-monitor-list">
          {monitor.capability_references.map((ref) => {
            const assembled = monitor.capabilities.find((cap) => cap.capability_id === ref.capability_id);
            const used = assembled?.calls.some((call) => call.executed && call.state === "succeeded") ?? false;
            return (
              <li key={ref.capability_id}>
                <CapabilityChip kind={ref.kind} iconKey={ref.icon_key} name={ref.display_name} />
                <span className="uw-monitor-row-note">
                  {assembled === undefined ? "已选择"
                    : assembled.assembly === "failed" ? "装配失败"
                      : assembled.assembly === "loaded" ? "已加载" : "已装配"}
                  {assembled !== undefined && assembled.assembly !== "failed"
                    ? (used ? "·已调用" : terminal ? "·未调用" : "") : ""}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
      {calls.length > 0 && (
        <section aria-label="调用时间线">
          <Typography.Text type="secondary" className="uw-monitor-zone-title">调用时间线</Typography.Text>
          <ul className="uw-monitor-list">
            {calls.map((call, index) => (
              <li key={`${call.round}:${call.tool_name}:${index}`}>
                <span className="uw-monitor-row-name">{call.capability_name} · {call.tool_name}</span>
                <span className="uw-monitor-row-note">
                  {call.round > 1 ? `第 ${call.round} 轮 · ` : ""}{CALL_STATE_LABELS[call.state]}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="来源">
        <Typography.Text type="secondary" className="uw-monitor-zone-title">来源</Typography.Text>
        {sources.length === 0 && <Typography.Text type="secondary">暂无已核验来源</Typography.Text>}
        {fileSources.map((resource) => (
          <ResourceRow key={`${resource.role}:${resource.resource_id}`} resource={resource} onOpen={onOpen} />
        ))}
        {webSources.length > 0 && (
          <Sources
            items={webSources.map((resource) => ({ key: resource.resource_id, title: resource.title }))}
            onClick={(item) => {
              const target = webSources.find((resource) => resource.resource_id === item.key);
              if (target) onOpen(target);
            }}
          />
        )}
        {monitor.coverage.length > 0 && (
          <Typography.Text type="secondary" className="uw-monitor-coverage">
            {monitor.coverage.length} 次工具调用未提供可核验的资料记录
          </Typography.Text>
        )}
      </section>
    </div>
  );
}

export function TaskMonitorPanel({ rounds, selectedReplyId, onSelect, loading, error, onRetry, onOpen }: {
  rounds: MonitorRound[];
  selectedReplyId: string | null;
  onSelect: (replyId: string | null) => void;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onOpen: (resource: MonitorResource) => void;
}) {
  const aggregate = aggregateMonitors(rounds);
  const selected = selectedReplyId === null
    ? null
    : rounds.find((item) => item.reply_id === selectedReplyId) ?? null;
  const monitor = selected === null ? aggregate.monitor : selected.monitor;
  const calls = selected === null
    ? aggregate.calls
    : aggregate.calls.filter((call) => {
        const index = rounds.findIndex((item) => item.reply_id === selected.reply_id);
        return call.round === index + 1;
      });
  const allTerminal = rounds.length > 0
    && rounds.every((item) => ["terminal", "admission_rejected"].includes(item.run_state));
  const terminal = selected === null ? allTerminal : ["terminal", "admission_rejected"].includes(selected.run_state);
  const missingNote = selected === null && aggregate.missingRounds > 0
    ? rounds.length === aggregate.missingRounds ? "历史任务未记录监控" : "部分历史任务未记录监控"
    : null;
  return (
    <aside className="uw-monitor" aria-label="当前任务监控">
      <div className="uw-monitor-head">
        <Typography.Text strong>当前任务</Typography.Text>
        {rounds.length > 1 && (
          <Select
            size="small"
            className="uw-monitor-select"
            value={selected === null ? AGGREGATE : selected.reply_id}
            onChange={(value: string) => onSelect(value === AGGREGATE ? null : value)}
            options={[
              { value: AGGREGATE, label: "全部轮次" },
              ...rounds.map((item, index) => ({ value: item.reply_id, label: `第 ${index + 1} 轮` })),
            ]}
          />
        )}
      </div>
      {loading && <Typography.Text type="secondary" role="status">监控加载中…</Typography.Text>}
      {error && (
        <div role="alert" className="uw-monitor-error">
          <Typography.Text type="danger">监控读取失败，已有内容保留</Typography.Text>
          <button type="button" className="uw-monitor-retry" onClick={onRetry}>重试</button>
        </div>
      )}
      {rounds.length === 0 && !loading && !error && (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} styles={{ image: { height: 40 } }} description="暂无当前任务记录" />
      )}
      {missingNote !== null && (
        <Typography.Text type="secondary">{missingNote}</Typography.Text>
      )}
      {rounds.length > 0 && monitor === null && !loading && missingNote === null && (
        <Typography.Text type="secondary">历史任务未记录监控</Typography.Text>
      )}
      {monitor !== null && (
        <MonitorSections monitor={monitor} terminal={terminal} calls={calls} onOpen={onOpen} />
      )}
    </aside>
  );
}
