import { Button, Collapse, Input, InputNumber, Modal, Select, Switch, Typography } from "antd";
import { useEffect, useState, type ReactNode } from "react";
import type { AutomationSchedule, AutomationTaskView, AutomationTemplateView } from "../../api";
import {
  AUTOMATION_COPY,
  PLAN_KIND_OPTIONS,
  VALIDATION_COPY,
  WEEKDAY_OPTIONS,
  planProblemMessage,
} from "../../copy/automation";
import { describeError, type DescribedError } from "../../copy/errors";
import { useCreateAutomationTask, useUpdateAutomationTask } from "../../queries/automation";
import { useArchivedSpaces, useWorkspaces } from "../../queries/workspace";
import {
  blankOncePlan,
  carryPlanTimezone,
  emptyPlan,
  planFromSchedule,
  planProblem,
  planToSchedule,
  type PlanDraft,
  type PlanKind,
} from "./scheduleDraft";
import "./automation.css";

export interface AutomationTaskDialogProps {
  open: boolean;
  mode: "create" | "edit";
  task?: AutomationTaskView;
  template?: AutomationTemplateView;
  onClose: () => void;
  onSaved: () => void;
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="uw-automation-field">
      <label className="uw-automation-field-label" htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

export function AutomationTaskDialog({
  open, mode, task, template, onClose, onSaved,
}: AutomationTaskDialogProps) {
  const spaces = useWorkspaces();
  const editingTask = mode === "edit" ? task : undefined;
  const activeSpaces = spaces.data ?? [];
  const originalSpaceMissing =
    editingTask !== undefined &&
    spaces.data !== undefined &&
    editingTask.space_id !== "" &&
    !activeSpaces.some((space) => space.id === editingTask.space_id);
  const archivedSpaces = useArchivedSpaces({ enabled: originalSpaceMissing });
  const archivedOriginal = originalSpaceMissing
    ? archivedSpaces.data?.find((space) => space.id === editingTask.space_id)
    : undefined;
  const create = useCreateAutomationTask();
  const update = useUpdateAutomationTask();
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [plan, setPlan] = useState<PlanDraft | null>(null);
  const [planDirty, setPlanDirty] = useState(false);
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<DescribedError | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const editing = mode === "edit" && task !== undefined;
    setName(editing ? task.name : template?.title ?? "");
    setPrompt(editing ? task.prompt : template?.default_prompt ?? "");
    setPlan(
      editing
        ? planFromSchedule(task.schedule)
        : template === undefined
          ? emptyPlan()
          : planFromSchedule(template.default_schedule) ?? blankOncePlan(),
    );
    setPlanDirty(false);
    setEnabled(editing ? task.enabled : true);
    // 编辑先保留任务原绑定（含已归档不在活跃列表的空间），创建时再按默认空间补齐
    setSpaceId(editing && task.space_id !== "" ? task.space_id : null);
    setProblem(null);
    setFailure(null);
  }, [open, mode, task, template]);

  useEffect(() => {
    if (!open) return;
    const list = spaces.data ?? [];
    if (list.length === 0) return;
    setSpaceId((current) => {
      if (current !== null) return current;
      return (list.find((space) => space.kind === "default") ?? list[0]).id;
    });
  }, [open, spaces.data]);

  const patchPlan = (patch: Partial<PlanDraft>) => {
    setPlanDirty(true);
    setPlan((current) => (current === null ? { ...emptyPlan(), ...patch } : { ...current, ...patch }));
  };

  const submit = async () => {
    if (mode === "edit" && task === undefined) return;
    const cleanName = name.trim();
    const cleanPrompt = prompt.trim();
    if (cleanName === "") { setProblem(VALIDATION_COPY.nameRequired); return; }
    if (cleanPrompt === "") { setProblem(VALIDATION_COPY.promptRequired); return; }
    if (spaceId === null) { setProblem(VALIDATION_COPY.spaceRequired); return; }
    let schedule: AutomationSchedule | undefined;
    if (plan === null) {
      if (mode === "create") { setProblem(VALIDATION_COPY.planRequired); return; }
    } else if (mode === "create" || planDirty) {
      const issue = planProblem(plan);
      if (issue !== null) { setProblem(planProblemMessage(issue)); return; }
      const built = planToSchedule(plan);
      if (built === null) { setProblem(VALIDATION_COPY.planRequired); return; }
      // 编辑只在用户真正改动计划时提交；未改动不提交，避免重建计划丢字段或过点单次被拒
      schedule = mode === "edit" ? carryPlanTimezone(built, task?.schedule ?? null) : built;
    }
    setProblem(null);
    setSaving(true);
    try {
      const result = mode === "create"
        ? await create.mutateAsync({
          name: cleanName,
          prompt: cleanPrompt,
          schedule: schedule as AutomationSchedule,
          space_id: spaceId,
          enabled,
          source: template === undefined ? "blank" : "template",
        })
        : await update.mutateAsync({
          task_id: task?.id ?? "",
          name: cleanName,
          prompt: cleanPrompt,
          ...(schedule === undefined ? {} : { schedule }),
          space_id: spaceId,
          enabled,
        });
      if (result.status === 201 || result.status === 200) {
        setFailure(null);
        onSaved();
        return;
      }
      // 保存失败保留草稿，给可重试原因；原始信息只收进技术详情
      setFailure(describeError(result));
    } finally {
      setSaving(false);
    }
  };

  const spaceOptions: Array<{ value: string; label: string; disabled?: boolean }> =
    activeSpaces.map((space) => ({ value: space.id, label: space.name }));
  if (originalSpaceMissing && editingTask !== undefined) {
    const name = archivedOriginal?.name ?? AUTOMATION_COPY.archivedSpaceUnknown;
    spaceOptions.push({
      value: editingTask.space_id,
      label: `${name}（${AUTOMATION_COPY.archivedSpaceTag}）`,
      disabled: true,
    });
  }

  return (
    <Modal
      open={open}
      title={mode === "create" ? AUTOMATION_COPY.createTitle : AUTOMATION_COPY.editTitle}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={AUTOMATION_COPY.save}
      cancelText={AUTOMATION_COPY.cancel}
      confirmLoading={saving}
      destroyOnHidden
      width={560}
    >
      <div className="uw-automation-dialog">
        <Field id="uw-automation-name" label={AUTOMATION_COPY.nameLabel}>
          <Input
            id="uw-automation-name"
            value={name}
            placeholder={AUTOMATION_COPY.namePlaceholder}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field id="uw-automation-prompt" label={AUTOMATION_COPY.promptLabel}>
          <Input.TextArea
            id="uw-automation-prompt"
            value={prompt}
            placeholder={AUTOMATION_COPY.promptPlaceholder}
            autoSize={{ minRows: 4, maxRows: 10 }}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </Field>
        <div className="uw-automation-plan">
          <Field id="uw-automation-plan-kind" label={AUTOMATION_COPY.planLabel}>
            <Select<PlanKind>
              id="uw-automation-plan-kind"
              value={plan?.kind}
              placeholder={AUTOMATION_COPY.planLabel}
              options={PLAN_KIND_OPTIONS}
              virtual={false}
              onChange={(value) => patchPlan({ kind: value })}
            />
          </Field>
          {plan === null && (
            <p className="uw-automation-field-note">
              {task?.schedule_text}
              {task?.schedule_text ? " · " : ""}
              {AUTOMATION_COPY.keepCurrentPlan}
            </p>
          )}
          {plan !== null && plan.kind !== "interval" && plan.kind !== "once" && (
            <Field id="uw-automation-plan-time" label={AUTOMATION_COPY.timeLabel}>
              <Input
                id="uw-automation-plan-time"
                type="time"
                value={plan.time}
                onChange={(event) => patchPlan({ time: event.target.value })}
              />
            </Field>
          )}
          {plan?.kind === "weekly" && (
            <Field id="uw-automation-plan-weekday" label={AUTOMATION_COPY.weekdayLabel}>
              <Select
                id="uw-automation-plan-weekday"
                value={plan.weekday}
                options={WEEKDAY_OPTIONS}
                virtual={false}
                onChange={(value) => patchPlan({ weekday: value })}
              />
            </Field>
          )}
          {plan?.kind === "monthly" && (
            <Field id="uw-automation-plan-day" label={AUTOMATION_COPY.dayOfMonthLabel}>
              <InputNumber
                id="uw-automation-plan-day"
                min={1}
                max={31}
                value={plan.dayOfMonth}
                onChange={(value) => patchPlan({ dayOfMonth: typeof value === "number" ? value : 0 })}
              />
            </Field>
          )}
          {plan?.kind === "interval" && (
            <Field id="uw-automation-plan-hours" label={AUTOMATION_COPY.hoursLabel}>
              <InputNumber
                id="uw-automation-plan-hours"
                min={1}
                max={720}
                value={plan.hours}
                onChange={(value) => patchPlan({ hours: typeof value === "number" ? value : 0 })}
              />
            </Field>
          )}
          {plan?.kind === "once" && (
            <>
              <Field id="uw-automation-plan-date" label={AUTOMATION_COPY.dateLabel}>
                <Input
                  id="uw-automation-plan-date"
                  type="date"
                  value={plan.date}
                  onChange={(event) => patchPlan({ date: event.target.value })}
                />
              </Field>
              <Field id="uw-automation-plan-once-time" label={AUTOMATION_COPY.onceTimeLabel}>
                <Input
                  id="uw-automation-plan-once-time"
                  type="time"
                  value={plan.onceTime}
                  onChange={(event) => patchPlan({ onceTime: event.target.value })}
                />
              </Field>
            </>
          )}
        </div>
        <Field id="uw-automation-space" label={AUTOMATION_COPY.spaceLabel}>
          <Select
            id="uw-automation-space"
            value={spaceId ?? undefined}
            placeholder={AUTOMATION_COPY.spacePlaceholder}
            loading={spaces.isPending}
            options={spaceOptions}
            onChange={(value) => setSpaceId(value)}
          />
          {originalSpaceMissing && spaceId === editingTask?.space_id && (
            <p className="uw-automation-field-note">{AUTOMATION_COPY.archivedSpaceNote}</p>
          )}
          {spaces.isError && (
            <p className="uw-automation-field-note">
              工作空间加载失败
              <Button size="small" onClick={() => void spaces.refetch()}>{AUTOMATION_COPY.retry}</Button>
            </p>
          )}
        </Field>
        <div className="uw-automation-field uw-automation-field-inline">
          <Switch
            checked={enabled}
            aria-label={AUTOMATION_COPY.enabledLabel}
            onChange={(value) => setEnabled(value)}
          />
          <span className="uw-automation-field-label">{AUTOMATION_COPY.enabledLabel}</span>
          <span className="uw-automation-field-note">{AUTOMATION_COPY.enabledHint}</span>
        </div>
        {problem !== null && (
          <p role="alert" className="uw-automation-dialog-error">{problem}</p>
        )}
        {failure !== null && (
          <div role="alert" className="uw-automation-dialog-error">
            <Typography.Text type="danger">{failure.message}</Typography.Text>
            {failure.technicalDetail !== undefined && (
              <Collapse
                size="small"
                items={[{
                  key: "raw",
                  label: AUTOMATION_COPY.technicalDetail,
                  children: <Typography.Text type="secondary" code>{failure.technicalDetail}</Typography.Text>,
                }]}
              />
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
