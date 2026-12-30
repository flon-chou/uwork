import { App, Button, Typography } from "antd";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { AutomationOccurrenceView } from "../../api";
import { QueryState } from "../../components/QueryState";
import { DataList } from "../../components/ui/DataList";
import { DetailDrawer } from "../../components/ui/DetailDrawer";
import {
  AUTOMATION_COPY,
  creditsText,
  durationText,
  localMomentText,
  missedCountText,
  occurrenceStatusLabel,
  occurrenceTotalText,
} from "../../copy/automation";
import { describeError, errorCodeMessage, queryErrorMessage } from "../../copy/errors";
import { parseTimestamp } from "../../format/datetime";
import { useAutomationOccurrences, useRerunAutomation } from "../../queries/automation";
import { useSidebarSessions } from "../../queries/identity";
import "./automation.css";

export interface AutomationOccurrenceDrawerProps {
  open: boolean;
  taskId: string | null;
  taskName: string;
  /** 已删除任务只读查看，不提供补跑。 */
  readOnly?: boolean;
  onClose: () => void;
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

function elapsedMs(row: AutomationOccurrenceView): number | null {
  if (row.started_at === null || row.finished_at === null) return null;
  const started = parseTimestamp(row.started_at);
  const finished = parseTimestamp(row.finished_at);
  if (started === null || finished === null) return null;
  return finished.getTime() - started.getTime();
}

type RerunState = "pending" | "done" | "failed";

export function AutomationOccurrenceDrawer({
  open, taskId, taskName, readOnly = false, onClose,
}: AutomationOccurrenceDrawerProps) {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const query = useAutomationOccurrences(open ? taskId : null);
  const rerun = useRerunAutomation();
  const sessions = useSidebarSessions();
  const [rerunState, setRerunState] = useState<Record<string, RerunState>>({});
  // 同一条记录重复点击共用一个意图标识：内核至多创建一次，失败后仍可重试
  const intents = useRef(new Map<string, string>());

  const intentId = (occurrenceId: string): string => {
    const existing = intents.current.get(occurrenceId);
    if (existing !== undefined) return existing;
    const created = crypto.randomUUID();
    intents.current.set(occurrenceId, created);
    return created;
  };

  const onRerun = async (occurrenceId: string) => {
    if (taskId === null) return;
    setRerunState((current) => ({ ...current, [occurrenceId]: "pending" }));
    const result = await rerun.mutateAsync({
      task_id: taskId,
      occurrence_id: occurrenceId,
      idempotency_id: intentId(occurrenceId),
    });
    const next: RerunState = result.status === 200 ? "done" : "failed";
    setRerunState((current) => ({ ...current, [occurrenceId]: next }));
    if (result.status !== 200) message.error(describeError(result).message);
  };

  const occurrences =
    query.data?.pages.flatMap((page) => page.occurrences) ?? [];
  const total = query.data?.pages[0]?.total ?? 0;

  const renderRow = (row: AutomationOccurrenceView) => {
    const elapsed = elapsedMs(row);
    const queued = row.report?.queued_ms;
    const credits = row.report?.credits_consumed;
    const reason = row.report?.failure_reason;
    const agentId = row.session_id === null ? null : agentIdOf(sessions.data, row.session_id);
    const state = rerunState[row.id];
    return (
      <div className="uw-automation-occurrence" data-testid="automation-occurrence">
        <div className="uw-automation-occurrence-head">
          <span className={`uw-automation-occurrence-status is-${row.status}`}>
            {occurrenceStatusLabel(row.status)}
          </span>
          <span className="uw-automation-occurrence-time">
            {AUTOMATION_COPY.plannedAt} {localMomentText(row.planned_at)}
          </span>
        </div>
        {row.status === "missed" && row.missed_count > 1 && (
          <p className="uw-automation-occurrence-line">{missedCountText(row.missed_count)}</p>
        )}
        {elapsed !== null && (
          <p className="uw-automation-occurrence-line">
            {AUTOMATION_COPY.duration} {durationText(elapsed)}
          </p>
        )}
        {typeof queued === "number" && (
          <p className="uw-automation-occurrence-line">
            {AUTOMATION_COPY.queued} {durationText(queued)}
          </p>
        )}
        {typeof credits === "number" && (
          <p className="uw-automation-occurrence-line">{creditsText(credits)}</p>
        )}
        {row.report?.partial_due_to_credit === true && (
          <p className="uw-automation-occurrence-line">{AUTOMATION_COPY.partialDueToCredit}</p>
        )}
        {row.report?.summary !== undefined && row.report.summary !== "" && (
          <p className="uw-automation-occurrence-line">
            {AUTOMATION_COPY.summary}：{row.report.summary}
          </p>
        )}
        {reason !== undefined && reason !== "" && (
          <p className="uw-automation-occurrence-line">
            {AUTOMATION_COPY.failure}：{errorCodeMessage(reason) ?? "执行未完成，请稍后重试。"}
          </p>
        )}
        <div className="uw-automation-occurrence-actions">
          {row.session_id !== null && agentId !== null && (
            <Button
              size="small"
              type="link"
              onClick={() => navigate(`/chat/${row.session_id}/${agentId}`)}
            >
              {AUTOMATION_COPY.openSession}
            </Button>
          )}
          {row.status === "missed" && !readOnly && (
            <Button
              size="small"
              disabled={state === "pending" || state === "done"}
              onClick={() => void onRerun(row.id)}
            >
              {state === "done"
                ? AUTOMATION_COPY.rerunDone
                : state === "pending"
                  ? AUTOMATION_COPY.rerunPending
                  : AUTOMATION_COPY.rerun}
            </Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <DetailDrawer
      open={open}
      title={`${AUTOMATION_COPY.historyTitle} · ${taskName}`}
      onClose={onClose}
    >
      {query.isError ? (
        <div role="alert" className="uw-automation-dialog-error">
          <Typography.Text type="danger">{queryErrorMessage(query.error)}</Typography.Text>
          <Button size="small" onClick={() => void query.refetch()}>{AUTOMATION_COPY.retry}</Button>
        </div>
      ) : (
        <>
          {total > 0 && (
            <p className="uw-automation-occurrence-total">{occurrenceTotalText(total)}</p>
          )}
          <DataList
            items={occurrences}
            rowKey="id"
            render={renderRow}
            loading={query.isPending}
            empty={AUTOMATION_COPY.historyEmpty}
          />
          {query.hasNextPage && (
            <div className="uw-automation-occurrence-more">
              <Button
                size="small"
                loading={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {AUTOMATION_COPY.loadMore}
              </Button>
            </div>
          )}
        </>
      )}
    </DetailDrawer>
  );
}
