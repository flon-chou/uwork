import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AuthCallResult,
  AutomationCreateInput,
  AutomationOccurrenceStatus,
  AutomationOccurrenceView,
  AutomationReportView,
  AutomationSchedule,
  AutomationTaskView,
  AutomationTemplateView,
  AutomationUpdateInput,
} from "../api";
import { useAuthStore } from "../authStore";
import { accountKey, deviceKey } from "./keys";

const UNAVAILABLE = "读取失败";

function rows(body: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const value = body[key];
  if (!Array.isArray(value)) return [];
  return value.filter(
    (row): row is Record<string, unknown> => typeof row === "object" && row !== null,
  );
}

function text(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function nullableText(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value !== "" ? value : null;
}

function count(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function scheduleOf(value: unknown): AutomationSchedule | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  if (row.type === "once" && typeof row.at === "string") return { type: "once", at: row.at };
  if (row.type === "interval" && typeof row.every_seconds === "number") {
    return { type: "interval", every_seconds: row.every_seconds };
  }
  if (row.type === "calendar" && typeof row.cron === "string") {
    return typeof row.timezone === "string"
      ? { type: "calendar", cron: row.cron, timezone: row.timezone }
      : { type: "calendar", cron: row.cron };
  }
  return null;
}

function taskOf(row: Record<string, unknown>): AutomationTaskView | null {
  const id = text(row, "id");
  if (id === "") return null;
  return {
    id,
    name: text(row, "name"),
    prompt: text(row, "prompt"),
    schedule: scheduleOf(row.schedule),
    schedule_text: text(row, "schedule_text"),
    space_id: text(row, "space_id"),
    enabled: row.enabled === true,
    revision: count(row, "revision"),
    next_due_at: nullableText(row, "next_due_at"),
    model_id: nullableText(row, "model_id"),
    expires_at: nullableText(row, "expires_at"),
    output_mode: row.output_mode === "merged" ? "merged" : "new_session",
    unattended: row.unattended !== false,
    created_at: text(row, "created_at"),
    updated_at: text(row, "updated_at"),
  };
}

const OCCURRENCE_STATUSES: readonly string[] = ["pending", "running", "done", "failed", "missed"];

function reportOf(value: unknown): AutomationReportView | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  const report: AutomationReportView = {};
  if (typeof row.status === "string") report.status = row.status;
  if (typeof row.partial_due_to_credit === "boolean") report.partial_due_to_credit = row.partial_due_to_credit;
  if (typeof row.planned_at === "string") report.planned_at = row.planned_at;
  if (typeof row.started_at === "string") report.started_at = row.started_at;
  if (typeof row.finished_at === "string") report.finished_at = row.finished_at;
  if (typeof row.queued_ms === "number") report.queued_ms = row.queued_ms;
  if (typeof row.credits_consumed === "number") report.credits_consumed = row.credits_consumed;
  if (typeof row.failure_reason === "string") report.failure_reason = row.failure_reason;
  if (typeof row.summary === "string") report.summary = row.summary;
  if (typeof row.rerun_of === "string") report.rerun_of = row.rerun_of;
  return report;
}

function occurrenceOf(row: Record<string, unknown>): AutomationOccurrenceView | null {
  const id = text(row, "id");
  if (id === "") return null;
  const status = text(row, "status");
  return {
    id,
    task_id: text(row, "task_id"),
    task_name: text(row, "task_name"),
    task_deleted: row.task_deleted === true,
    trigger_type: text(row, "trigger_type"),
    planned_at: text(row, "planned_at"),
    started_at: nullableText(row, "started_at"),
    finished_at: nullableText(row, "finished_at"),
    status: (OCCURRENCE_STATUSES.includes(status) ? status : "pending") as AutomationOccurrenceStatus,
    session_id: nullableText(row, "session_id"),
    rerun_of: nullableText(row, "rerun_of"),
    missed_count: count(row, "missed_count"),
    covered_from: nullableText(row, "covered_from"),
    covered_through: nullableText(row, "covered_through"),
    report: reportOf(row.report),
  };
}

function templateOf(row: Record<string, unknown>): AutomationTemplateView | null {
  const id = text(row, "id");
  if (id === "") return null;
  return {
    id,
    title: text(row, "title"),
    description: text(row, "description"),
    icon: text(row, "icon"),
    default_schedule: scheduleOf(row.default_schedule),
    default_schedule_text: text(row, "default_schedule_text"),
    default_prompt: text(row, "default_prompt"),
  };
}

function bridge() {
  const value = window.uwork.automation;
  if (value === undefined) throw new Error(UNAVAILABLE);
  return value;
}

function useAccountId(): string | null {
  return useAuthStore((session) => session?.accountId ?? null);
}

/** 任务清单；includeDeleted=true 只返回已删除任务（墓碑分区只读展示）。 */
export function useAutomationTasks(includeDeleted = false) {
  const accountId = useAccountId();
  return useQuery({
    queryKey: accountKey(accountId, "automation-tasks", includeDeleted),
    queryFn: async (): Promise<AutomationTaskView[]> => {
      const result = await bridge().list(includeDeleted);
      if (result.status !== 200) throw new Error(UNAVAILABLE);
      return rows(result.body, "tasks")
        .map(taskOf)
        .filter((row): row is AutomationTaskView => row !== null);
    },
  });
}

export interface AutomationOccurrenceFilters {
  taskId: string | null;
  status: string | null;
}

const OCCURRENCE_PAGE_SIZE = 50;

export interface AutomationOccurrencePage {
  occurrences: AutomationOccurrenceView[];
  total: number;
  nextCursor: string | null;
}

/** 全局执行记录（游标分页；任务与状态筛选可选）。 */
export function useAutomationOccurrences(filters: AutomationOccurrenceFilters) {
  const accountId = useAccountId();
  return useInfiniteQuery({
    queryKey: accountKey(accountId, "automation-occurrences", filters.taskId, filters.status),
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | null;
    }): Promise<AutomationOccurrencePage> => {
      const result = await bridge().occurrences({
        limit: OCCURRENCE_PAGE_SIZE,
        ...(pageParam === null ? {} : { before: pageParam }),
        ...(filters.taskId === null ? {} : { task_id: filters.taskId }),
        ...(filters.status === null ? {} : { status: filters.status }),
      });
      if (result.status !== 200) throw new Error(UNAVAILABLE);
      return {
        occurrences: rows(result.body, "occurrences")
          .map(occurrenceOf)
          .filter((row): row is AutomationOccurrenceView => row !== null),
        total: count(result.body, "total"),
        nextCursor: nullableText(result.body, "next_cursor"),
      };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

export function useAutomationTemplates() {
  const accountId = useAccountId();
  return useQuery({
    queryKey: accountKey(accountId, "automation-templates"),
    queryFn: async (): Promise<AutomationTemplateView[]> => {
      const result = await bridge().templates();
      if (result.status !== 200) throw new Error(UNAVAILABLE);
      return rows(result.body, "templates")
        .map(templateOf)
        .filter((row): row is AutomationTemplateView => row !== null);
    },
  });
}

/** 保持本机唤醒（设备级开关，默认开）。 */
export function useAutomationKeepAwake() {
  return useQuery({
    queryKey: deviceKey("automation-keep-awake"),
    queryFn: async (): Promise<boolean> => {
      const result = await bridge().getKeepAwake();
      if (result.status !== 200) throw new Error(UNAVAILABLE);
      return result.body.keep_awake === true;
    },
  });
}

export function useSetAutomationKeepAwake() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (enabled: boolean): Promise<AuthCallResult> => bridge().setKeepAwake(enabled),
    onSuccess: async (result) => {
      if (result.status === 200) {
        await queryClient.invalidateQueries({ queryKey: deviceKey("automation-keep-awake") });
      }
    },
  });
}

function useInvalidateAutomation() {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  return async () => {
    await queryClient.invalidateQueries({ queryKey: accountKey(accountId, "automation-tasks") });
    await queryClient.invalidateQueries({ queryKey: accountKey(accountId, "automation-occurrences") });
  };
}

export function useCreateAutomationTask() {
  const invalidate = useInvalidateAutomation();
  return useMutation({
    mutationFn: async (input: AutomationCreateInput): Promise<AuthCallResult> => {
      const value = window.uwork.automation;
      if (value === undefined) return { status: 503, body: { detail: "定时任务通道不可用" } };
      return value.create(input);
    },
    onSuccess: async (result) => {
      if (result.status === 201) await invalidate();
    },
  });
}

export function useUpdateAutomationTask() {
  const invalidate = useInvalidateAutomation();
  return useMutation({
    mutationFn: async (input: AutomationUpdateInput): Promise<AuthCallResult> => {
      const value = window.uwork.automation;
      if (value === undefined) return { status: 503, body: { detail: "定时任务通道不可用" } };
      return value.update(input);
    },
    onSuccess: async (result) => {
      if (result.status === 200) await invalidate();
    },
  });
}

export function useRemoveAutomationTask() {
  const invalidate = useInvalidateAutomation();
  return useMutation({
    mutationFn: async (taskId: string): Promise<AuthCallResult> => {
      const value = window.uwork.automation;
      if (value === undefined) return { status: 503, body: { detail: "定时任务通道不可用" } };
      return value.remove(taskId);
    },
    onSuccess: async (result) => {
      if (result.status === 204) await invalidate();
    },
  });
}

export function useRerunAutomation() {
  const invalidate = useInvalidateAutomation();
  return useMutation({
    mutationFn: async (input: {
      task_id: string;
      occurrence_id: string;
      idempotency_id: string;
    }): Promise<AuthCallResult> => {
      const value = window.uwork.automation;
      if (value === undefined) return { status: 503, body: { detail: "定时任务通道不可用" } };
      return value.rerun(input);
    },
    onSuccess: async (result) => {
      if (result.status === 200) await invalidate();
    },
  });
}
