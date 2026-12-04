// 当前任务监控（US-CLI-71/60）：唯一聊天状态的只读派生视图，五区紧凑呈现。
// 不另订阅 SSE、不建 store；进展不造百分比；总结取本轮最终回复并标「模型总结」。
import { Empty, Select, Typography } from "antd";
import { FileCard, Sources } from "@ant-design/x";
import { FolderOutlined, LinkOutlined } from "@ant-design/icons";
import type { MonitorRound, MonitorResource } from "../../../../shared/chat-capabilities";
import { CapabilityChip } from "../../components/CapabilityChip";

const CALL_STATE_LABEL: Record<string, string> = {
  requested: "已请求", awaiting_permission: "等待确认", invoked: "调用中",
  succeeded: "已成功", failed: "失败", denied: "已拒绝，未执行", interrupted: "已中断",
};
const TASK_STATE_LABEL: Record<string, string> = {
  pending: "待开始", in_progress: "进行中", completed: "已完成",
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

export function TaskMonitorPanel({ rounds, selectedReplyId, onSelect, summaryText, loading, error, onRetry, onOpen }: {
  rounds: MonitorRound[];
  selectedReplyId: string | null;
  onSelect: (replyId: string) => void;
  summaryText: string | null;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onOpen: (resource: MonitorResource) => void;
}) {
  const round = rounds.find((item) => item.reply_id === selectedReplyId) ?? rounds[rounds.length - 1] ?? null;
  const monitor = round?.monitor ?? null;
  const outputs = monitor?.resources.filter((item) => item.role === "output") ?? [];
  const sources = monitor?.resources.filter((item) => item.role === "source") ?? [];
  const webSources = sources.filter((item) => item.entry_kind === "website");
  const fileSources = sources.filter((item) => item.entry_kind !== "website");
  const terminal = round !== null && ["terminal", "admission_rejected"].includes(round.run_state);
  return (
    <aside className="uw-monitor" aria-label="当前任务监控">
      <div className="uw-monitor-head">
        <Typography.Text strong>当前任务</Typography.Text>
        {rounds.length > 1 && (
          <Select
            size="small"
            className="uw-monitor-select"
            value={round?.reply_id ?? undefined}
            onChange={onSelect}
            options={rounds.map((item, index) => ({ value: item.reply_id, label: `第 ${index + 1} 轮` }))}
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
      {round === null && !loading && !error && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} styles={{ image: { height: 40 } }} description="暂无本轮记录" />}
      {round !== null && monitor === null && !loading && (
        <Typography.Text type="secondary">历史轮未记录监控</Typography.Text>
      )}
      {monitor !== null && (
        <div className="uw-monitor-zones">
          <section aria-label="进展">
            <Typography.Text type="secondary" className="uw-monitor-zone-title">进展</Typography.Text>
            {monitor.tasks.length === 0 && (monitor.calls ?? []).length === 0
              && monitor.capabilities.every((cap) => cap.calls.length === 0) && (
              <Typography.Text type="secondary">{terminal ? "本轮无计划与调用记录" : "等待模型行动"}</Typography.Text>
            )}
            <ul className="uw-monitor-list">
              {monitor.tasks.map((task) => (
                <li key={task.task_id}>
                  <span>{task.name}</span>
                  <span className="uw-monitor-row-note">
                    {TASK_STATE_LABEL[task.state]}{task.reused ? "·沿用计划" : ""}
                  </span>
                </li>
              ))}
              {(monitor.calls ?? []).map((call) => (
                <li key={call.tool_call_id}>
                  <span>{call.name}</span>
                  <span className="uw-monitor-row-note">{CALL_STATE_LABEL[call.state] ?? call.state}</span>
                </li>
              ))}
              {monitor.capabilities.flatMap((cap) => cap.calls.map((call) => (
                <li key={call.tool_call_id}>
                  <span>{call.name}</span>
                  <span className="uw-monitor-row-note">{CALL_STATE_LABEL[call.state] ?? call.state}</span>
                </li>
              )))}
            </ul>
          </section>
          <section aria-label="总结">
            <Typography.Text type="secondary" className="uw-monitor-zone-title">总结</Typography.Text>
            {summaryText !== null && summaryText !== ""
              ? <div className="uw-monitor-summary"><Typography.Text type="secondary">模型总结</Typography.Text><div>{summaryText}</div></div>
              : <Typography.Text type="secondary">{terminal ? "暂无总结" : "运行中，暂无总结"}</Typography.Text>}
          </section>
          <section aria-label="输出产物">
            <Typography.Text type="secondary" className="uw-monitor-zone-title">输出产物</Typography.Text>
            {outputs.length === 0
              ? <Typography.Text type="secondary">暂无已核验产物</Typography.Text>
              : outputs.map((resource) => <ResourceRow key={resource.resource_id} resource={resource} onOpen={onOpen} />)}
          </section>
          <section aria-label="资料来源">
            <Typography.Text type="secondary" className="uw-monitor-zone-title">资料来源</Typography.Text>
            {sources.length === 0 && <Typography.Text type="secondary">暂无已核验来源</Typography.Text>}
            {fileSources.map((resource) => <ResourceRow key={resource.resource_id} resource={resource} onOpen={onOpen} />)}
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
          <section aria-label="本轮能力">
            <Typography.Text type="secondary" className="uw-monitor-zone-title">本轮能力</Typography.Text>
            {monitor.capability_references.length === 0 && <Typography.Text type="secondary">本轮未引用能力</Typography.Text>}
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
                        ? (used ? "·已调用" : terminal ? "·本轮未调用" : "") : ""}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      )}
    </aside>
  );
}
