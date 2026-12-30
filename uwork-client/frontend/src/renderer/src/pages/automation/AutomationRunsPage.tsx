import { App, Button, Segmented, Select, Skeleton, Typography } from "antd";
import { useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { AutomationOccurrenceView } from "../../api";
import { SettingsEmpty } from "../../components/settings/SettingsLayout";
import {
  AUTOMATION_COPY,
  creditsText,
  durationText,
  localClockText,
  localMomentText,
  localSecondText,
  missedCountText,
  occurrenceStatusLabel,
  runsTotalText,
  triggerLabel,
} from "../../copy/automation";
import { describeError, errorCodeMessage, queryErrorMessage } from "../../copy/errors";
import { parseTimestamp } from "../../format/datetime";
import {
  useAutomationOccurrences,
  useAutomationTasks,
  useRerunAutomation,
} from "../../queries/automation";
import { useSidebarSessions } from "../../queries/identity";
import { AutomationShell } from "./AutomationShell";
import "./automation.css";

type GroupBy = "day" | "week" | "month";

const STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: AUTOMATION_COPY.allStatuses },
  { value: "done", label: occurrenceStatusLabel("done") },
  { value: "failed", label: occurrenceStatusLabel("failed") },
  { value: "missed", label: occurrenceStatusLabel("missed") },
  { value: "pending", label: occurrenceStatusLabel("pending") },
  { value: "running", label: occurrenceStatusLabel("running") },
];
type RerunState = "pending" | "done" | "failed";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function startOfWeek(day: Date): Date {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const offset = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - offset);
  return start;
}

function groupKeyOf(iso: string, groupBy: GroupBy): string {
  const moment = parseTimestamp(iso);
  if (moment === null) return "unknown";
  if (groupBy === "month") return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}`;
  if (groupBy === "week") {
    const start = startOfWeek(moment);
    return `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
  }
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
}

function groupLabelOf(key: string, groupBy: GroupBy): string {
  const [yearText, monthText, dayText] = key.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  if (groupBy === "month") return `${year}年${month}月`;
  const day = Number(dayText);
  if (groupBy === "week") {
    const start = new Date(year, month - 1, day);
    const end = new Date(year, month - 1, day + 6);
    return `${start.getMonth() + 1}月${start.getDate()}日 – ${end.getMonth() + 1}月${end.getDate()}日`;
  }
  return `${month}月${day}日`;
}

function dotClassOf(status: AutomationOccurrenceView["status"]): string {
  if (status === "done") return "is-ok";
  if (status === "failed") return "is-bad";
  if (status === "missed") return "is-warn";
  return "is-mute";
}

function tagClassOf(status: AutomationOccurrenceView["status"]): string {
  if (status === "done") return "is-ok";
  if (status === "failed") return "is-bad";
  if (status === "missed") return "is-warn";
  return "";
}

function elapsedMs(row: AutomationOccurrenceView): number | null {
  if (row.started_at === null || row.finished_at === null) return null;
  const started = parseTimestamp(row.started_at);
  const finished = parseTimestamp(row.finished_at);
  if (started === null || finished === null) return null;
  return finished.getTime() - started.getTime();
}

type SidebarData = ReturnType<typeof useSidebarSessions>["data"];

function agentIdOf(data: SidebarData, sessionId: string): string | null {
  if (data === undefined || data.status !== 200) return null;
  const direct = data.by_session.find((row) => row.session_id === sessionId);
  if (direct !== undefined) return direct.agent_id;
  for (const space of data.spaces) {
    const found = space.sessions.find((row) => row.session_id === sessionId);
    if (found !== undefined) return found.agent_id;
  }
  return null;
}

export default function AutomationRunsPage() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const taskFilter = searchParams.get("task");
  const [statusFilter, setStatusFilter] = useState("");
  const [groupBy, setGroupBy] = useState<GroupBy>("day");
  const tasks = useAutomationTasks(false);
  const deleted = useAutomationTasks(true);
  const sessions = useSidebarSessions();
  const rerun = useRerunAutomation();
  const [rerunState, setRerunState] = useState<Record<string, RerunState>>({});
  // 同一条记录重复点击共用一个意图标识：内核至多创建一次，失败后仍可重试
  const intents = useRef(new Map<string, string>());

  const query = useAutomationOccurrences({
    taskId: taskFilter,
    status: statusFilter === "" ? null : statusFilter,
  });

  const taskOptions = useMemo(() => {
    const deletedIds = new Set((deleted.data ?? []).map((task) => task.id));
    const options: Array<{ value: string; label: string }> = [
      { value: "", label: AUTOMATION_COPY.allTasks },
    ];
    for (const task of [...(tasks.data ?? []), ...(deleted.data ?? [])]) {
      options.push({
        value: task.id,
        label: deletedIds.has(task.id) ? `${task.name}（${AUTOMATION_COPY.deletedTaskTag}）` : task.name,
      });
    }
    if (taskFilter !== null && !options.some((option) => option.value === taskFilter)) {
      options.push({ value: taskFilter, label: taskFilter });
    }
    return options;
  }, [tasks.data, deleted.data, taskFilter]);

  const pages = query.data?.pages ?? [];
  const occurrences = pages.flatMap((page) => page.occurrences);
  const total = pages[0]?.total ?? 0;

  const groups = useMemo(() => {
    const result: Array<{ key: string; label: string; items: AutomationOccurrenceView[] }> = [];
    const index = new Map<string, number>();
    for (const item of occurrences) {
      const key = groupKeyOf(item.planned_at, groupBy);
      const existing = index.get(key);
      if (existing === undefined) {
        index.set(key, result.length);
        result.push({ key, label: groupLabelOf(key, groupBy), items: [item] });
      } else {
        result[existing].items.push(item);
      }
    }
    return result;
  }, [occurrences, groupBy]);

  const intentId = (occurrenceId: string): string => {
    const existing = intents.current.get(occurrenceId);
    if (existing !== undefined) return existing;
    const created = crypto.randomUUID();
    intents.current.set(occurrenceId, created);
    return created;
  };

  const onRerun = async (row: AutomationOccurrenceView) => {
    setRerunState((current) => ({ ...current, [row.id]: "pending" }));
    const result = await rerun.mutateAsync({
      task_id: row.task_id,
      occurrence_id: row.id,
      idempotency_id: intentId(row.id),
    });
    const next: RerunState = result.status === 200 ? "done" : "failed";
    setRerunState((current) => ({ ...current, [row.id]: next }));
    if (result.status !== 200) message.error(describeError(result).message);
  };

  const renderRow = (row: AutomationOccurrenceView) => {
    const elapsed = elapsedMs(row);
    const credits = row.report?.credits_consumed;
    const reason = row.report?.failure_reason;
    const summary = row.report?.summary;
    const agentId = row.session_id === null ? null : agentIdOf(sessions.data, row.session_id);
    const state = rerunState[row.id];
    const meta: string[] = [localSecondText(row.planned_at)];
    if (elapsed !== null) meta.push(`${AUTOMATION_COPY.duration} ${durationText(elapsed)}`);
    if (typeof credits === "number") meta.push(creditsText(credits));
    meta.push(triggerLabel(row.trigger_type));
    const covered = row.covered_from !== null && row.covered_through !== null
      ? `（${localMomentText(row.covered_from)} 至 ${localMomentText(row.covered_through)}）`
      : "";
    return (
      <div className="uw-automation-run" data-testid="automation-run" key={row.id}>
        <span className={`uw-automation-run-dot ${dotClassOf(row.status)}`} aria-hidden="true" />
        <div className="uw-automation-run-body">
          <div className="uw-automation-run-head">
            <span className="uw-automation-run-time">{localClockText(row.planned_at)}</span>
            <span className="uw-automation-run-name">{row.task_name}</span>
            <span className="uw-automation-tag">{AUTOMATION_COPY.localTag}</span>
            <span className={`uw-automation-tag ${tagClassOf(row.status)}`}>
              {occurrenceStatusLabel(row.status)}
            </span>
            {row.task_deleted && (
              <span className="uw-automation-tag">{AUTOMATION_COPY.deletedTaskTag}</span>
            )}
            <span className="uw-automation-run-actions">
              {row.session_id !== null && agentId !== null && (
                <Button
                  size="small"
                  type="link"
                  onClick={() => navigate(`/chat/${row.session_id}/${agentId}`)}
                >
                  {AUTOMATION_COPY.openSession}
                </Button>
              )}
              {row.status === "missed" && !row.task_deleted && (
                <Button
                  size="small"
                  disabled={state === "pending" || state === "done"}
                  onClick={() => void onRerun(row)}
                >
                  {state === "done"
                    ? AUTOMATION_COPY.rerunDone
                    : state === "pending"
                      ? AUTOMATION_COPY.rerunPending
                      : AUTOMATION_COPY.rerun}
                </Button>
              )}
            </span>
          </div>
          <div className="uw-automation-run-meta">{meta.join(" · ")}</div>
          {row.status === "missed" && (
            <div className="uw-automation-run-desc">
              {row.missed_count > 1 ? missedCountText(row.missed_count) : ""}{covered}
            </div>
          )}
          {row.status === "failed" && reason !== undefined && reason !== "" && (
            <div className="uw-automation-run-desc">
              {AUTOMATION_COPY.failure}：{errorCodeMessage(reason) ?? "执行未完成，请稍后重试。"}
            </div>
          )}
          {summary !== undefined && summary !== "" && (
            <div className="uw-automation-run-desc">
              {AUTOMATION_COPY.summary}：{summary}
            </div>
          )}
          {row.report?.partial_due_to_credit === true && (
            <div className="uw-automation-run-desc">{AUTOMATION_COPY.partialDueToCredit}</div>
          )}
        </div>
      </div>
    );
  };

  const setTaskFilter = (value: string) => {
    setSearchParams(value === "" ? {} : { task: value });
  };

  return (
    <AutomationShell onRefresh={() => void query.refetch()}>
      <div className="uw-automation-toolbar">
        <Segmented
          value={groupBy}
          onChange={(value) => setGroupBy(value as GroupBy)}
          options={[
            { value: "day", label: AUTOMATION_COPY.groupDay },
            { value: "week", label: AUTOMATION_COPY.groupWeek },
            { value: "month", label: AUTOMATION_COPY.groupMonth },
          ]}
        />
        <span className="uw-automation-toolbar-spacer" />
        <Select
          className="uw-automation-filter-task"
          value={taskFilter ?? ""}
          aria-label="任务筛选"
          virtual={false}
          onChange={setTaskFilter}
          options={taskOptions}
        />
        <Select
          className="uw-automation-filter-status"
          value={statusFilter}
          aria-label="状态筛选"
          virtual={false}
          onChange={(value) => setStatusFilter(value)}
          options={STATUS_OPTIONS}
        />
      </div>
      {query.isPending ? (
        <div aria-busy="true"><Skeleton active paragraph={{ rows: 4 }} /></div>
      ) : query.isError ? (
        <div role="alert" className="uw-query-state">
          <Typography.Text type="danger">{queryErrorMessage(query.error)}</Typography.Text>
          <Button size="small" onClick={() => void query.refetch()}>{AUTOMATION_COPY.retry}</Button>
        </div>
      ) : occurrences.length === 0 ? (
        <SettingsEmpty>{AUTOMATION_COPY.runsEmpty}</SettingsEmpty>
      ) : (
        <>
          <div className="uw-automation-tl">
            {groups.map((group) => (
              <section key={group.key} className="uw-automation-group">
                <div className="uw-automation-group-head">
                  <span className="uw-automation-group-dot" aria-hidden="true" />
                  <span className="uw-automation-group-label">{group.label}</span>
                </div>
                {group.items.map(renderRow)}
              </section>
            ))}
          </div>
          <div className="uw-automation-runs-foot">
            <span>{runsTotalText(total)}</span>
            {query.hasNextPage ? (
              <Button
                size="small"
                loading={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {AUTOMATION_COPY.loadMore}
              </Button>
            ) : (
              <Typography.Text type="secondary">{AUTOMATION_COPY.noMore}</Typography.Text>
            )}
          </div>
        </>
      )}
    </AutomationShell>
  );
}
