import { Button, Collapse, Input, InputNumber, Modal, Radio, Select, Switch, Typography } from "antd";
import { useEffect, useState } from "react";
import type {
  AutomationOutputMode,
  AutomationSchedule,
  AutomationTaskView,
  AutomationTemplateView,
  AutomationUpdateInput,
} from "../../api";
import {
  AUTOMATION_COPY,
  PLAN_KIND_OPTIONS,
  VALIDATION_COPY,
  WEEKDAY_OPTIONS,
  expiryDateText,
  expiryInstantOf,
  planProblemMessage,
} from "../../copy/automation";
import { describeError, type DescribedError } from "../../copy/errors";
import { useCreateAutomationTask, useUpdateAutomationTask } from "../../queries/automation";
import { useModelCatalog } from "../../queries/settings";
import { useArchivedSpaces, useWorkspaces } from "../../queries/workspace";
import {
  blankOncePlan,
  emptyPlan,
  planFromSchedule,
  planProblem,
  planToSchedule,
  timezoneOptions,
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

const NAME_MAX = 80;
const PROMPT_MAX = 8000;

interface ChangeSet {
  patch: AutomationUpdateInput;
  changed: boolean;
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
  const models = useModelCatalog();
  const create = useCreateAutomationTask();
  const update = useUpdateAutomationTask();

  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [plan, setPlan] = useState<PlanDraft | null>(null);
  const [initialPlan, setInitialPlan] = useState<PlanDraft | null>(null);
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [modelId, setModelId] = useState("");
  const [expiryOn, setExpiryOn] = useState(false);
  const [expiryDate, setExpiryDate] = useState("");
  const [outputMode, setOutputMode] = useState<AutomationOutputMode>("new_session");
  const [unattended, setUnattended] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<DescribedError | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const editing = mode === "edit" && task !== undefined;
    const nextPlan = editing
      ? planFromSchedule(task.schedule)
      : template === undefined
        ? emptyPlan()
        : planFromSchedule(template.default_schedule) ?? blankOncePlan();
    setName(editing ? task.name : template?.title ?? "");
    setPrompt(editing ? task.prompt : template?.default_prompt ?? "");
    setPlan(nextPlan);
    setInitialPlan(nextPlan);
    // 编辑先保留任务原绑定（含已归档不在活跃列表的空间），创建时再按默认空间补齐
    setSpaceId(editing && task.space_id !== "" ? task.space_id : null);
    setModelId(editing ? task.model_id ?? "" : "");
    setExpiryOn(editing && task.expires_at !== null);
    setExpiryDate(editing && task.expires_at !== null ? expiryDateText(task.expires_at) : "");
    setOutputMode(editing ? task.output_mode : "new_session");
    setUnattended(editing ? task.unattended : true);
    setEnabled(editing ? task.enabled : true);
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
    setPlan((current) => (current === null ? { ...emptyPlan(), ...patch } : { ...current, ...patch }));
  };

  const planDirty =
    mode === "edit" ? JSON.stringify(plan) !== JSON.stringify(initialPlan) : true;

  const modelOptions = (() => {
    const options: Array<{ value: string; label: string }> = [
      { value: "", label: AUTOMATION_COPY.modelDefault },
    ];
    for (const model of models.data?.models ?? []) {
      if (!model.is_available) continue;
      options.push({ value: model.model_id, label: model.label });
    }
    if (modelId !== "" && !options.some((item) => item.value === modelId)) {
      options.push({ value: modelId, label: modelId });
    }
    return options;
  })();

  const spaceOptions: Array<{ value: string; label: string; disabled?: boolean }> =
    activeSpaces.map((space) => ({ value: space.id, label: space.name }));
  if (originalSpaceMissing && editingTask !== undefined) {
    const spaceName = archivedOriginal?.name ?? AUTOMATION_COPY.archivedSpaceUnknown;
    spaceOptions.push({
      value: editingTask.space_id,
      label: `${spaceName}（${AUTOMATION_COPY.archivedSpaceTag}）`,
      disabled: true,
    });
  }

  const buildEditPatch = (): ChangeSet => {
    const patch: AutomationUpdateInput = { task_id: editingTask?.id ?? "" };
    let changed = false;
    const put = (key: keyof Omit<AutomationUpdateInput, "task_id">, value: unknown) => {
      (patch as unknown as Record<string, unknown>)[key] = value;
      changed = true;
    };
    if (editingTask === undefined) return { patch, changed };
    const cleanName = name.trim();
    const cleanPrompt = prompt.trim();
    if (cleanName !== editingTask.name) put("name", cleanName);
    if (cleanPrompt !== editingTask.prompt) put("prompt", cleanPrompt);
    if (spaceId !== null && spaceId !== editingTask.space_id) put("space_id", spaceId);
    if (enabled !== editingTask.enabled) put("enabled", enabled);
    const nextModel = modelId === "" ? null : modelId;
    if (nextModel !== editingTask.model_id) put("model_id", nextModel);
    const nextExpiry = expiryOn ? expiryInstantOf(expiryDate) : null;
    const expiryChanged = nextExpiry === null
      ? editingTask.expires_at !== null
      : editingTask.expires_at === null || Date.parse(nextExpiry) !== Date.parse(editingTask.expires_at);
    if (expiryChanged && (nextExpiry !== null || editingTask.expires_at !== null)) {
      put("expires_at", nextExpiry);
    }
    if (outputMode !== editingTask.output_mode) put("output_mode", outputMode);
    if (unattended !== editingTask.unattended) put("unattended", unattended);
    if (planDirty && plan !== null) {
      const built = planToSchedule(plan);
      if (built !== null) put("schedule", built);
    }
    return { patch, changed };
  };

  const editChanges = mode === "edit" ? buildEditPatch() : null;
  const dirty = editChanges === null || editChanges.changed;

  const submit = async () => {
    if (mode === "edit" && editingTask === undefined) return;
    const cleanName = name.trim();
    const cleanPrompt = prompt.trim();
    if (cleanName === "") { setProblem(VALIDATION_COPY.nameRequired); return; }
    if (cleanName.length > NAME_MAX) { setProblem(VALIDATION_COPY.nameTooLong); return; }
    if (cleanPrompt === "") { setProblem(VALIDATION_COPY.promptRequired); return; }
    if (cleanPrompt.length > PROMPT_MAX) { setProblem(VALIDATION_COPY.promptTooLong); return; }
    if (spaceId === null) { setProblem(VALIDATION_COPY.spaceRequired); return; }
    if (expiryOn) {
      const instant = expiryInstantOf(expiryDate);
      if (instant === null || Date.parse(instant) <= Date.now()) {
        setProblem(VALIDATION_COPY.expiryInvalid);
        return;
      }
    }
    let schedule: AutomationSchedule | undefined;
    if (mode === "create" || (planDirty && plan !== null)) {
      if (plan === null) { setProblem(VALIDATION_COPY.planRequired); return; }
      const issue = planProblem(plan);
      if (issue !== null) { setProblem(planProblemMessage(issue)); return; }
      const built = planToSchedule(plan);
      if (built === null) { setProblem(VALIDATION_COPY.planRequired); return; }
      schedule = built;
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
          model_id: modelId === "" ? null : modelId,
          expires_at: expiryOn ? expiryInstantOf(expiryDate) : null,
          output_mode: outputMode,
          unattended,
        })
        : await update.mutateAsync(
          schedule === undefined
            ? (editChanges?.patch ?? { task_id: editingTask?.id ?? "" })
            : { ...(editChanges?.patch ?? { task_id: editingTask?.id ?? "" }), schedule },
        );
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

  return (
    <Modal
      open={open}
      title={mode === "create" ? AUTOMATION_COPY.createTitle : AUTOMATION_COPY.editTitle}
      onCancel={onClose}
      footer={null}
      destroyOnHidden
      width={900}
    >
      <div className="uw-automation-dialog">
        <div className="uw-automation-dialog-body">
          <section className="uw-automation-main" aria-label="任务内容">
            <Input
              className="uw-automation-name"
              value={name}
              placeholder={AUTOMATION_COPY.namePlaceholder}
              aria-label={AUTOMATION_COPY.nameLabel}
              onChange={(event) => setName(event.target.value)}
            />
            <Input.TextArea
              className="uw-automation-prompt"
              value={prompt}
              placeholder={AUTOMATION_COPY.promptPlaceholder}
              autoSize={{ minRows: 8, maxRows: 16 }}
              aria-label={AUTOMATION_COPY.promptLabel}
              onChange={(event) => setPrompt(event.target.value)}
            />
            <div className="uw-automation-main-bar">
              <label className="uw-automation-bar-field">
                <span className="uw-automation-bar-label">{AUTOMATION_COPY.spaceLabel}</span>
                <Select
                  value={spaceId ?? undefined}
                  placeholder={AUTOMATION_COPY.spacePlaceholder}
                  loading={spaces.isPending}
                  options={spaceOptions}
                  virtual={false}
                  aria-label={AUTOMATION_COPY.spaceLabel}
                  onChange={(value) => setSpaceId(value)}
                />
              </label>
              <label className="uw-automation-bar-field">
                <span className="uw-automation-bar-label">{AUTOMATION_COPY.modelLabel}</span>
                <Select
                  value={modelId}
                  options={modelOptions}
                  loading={models.isPending}
                  virtual={false}
                  aria-label={AUTOMATION_COPY.modelLabel}
                  onChange={(value) => setModelId(value)}
                />
              </label>
            </div>
            {spaces.isError && (
              <p className="uw-automation-field-note">
                工作空间加载失败
                <Button size="small" onClick={() => void spaces.refetch()}>{AUTOMATION_COPY.retry}</Button>
              </p>
            )}
            {originalSpaceMissing && spaceId === editingTask?.space_id && (
              <p className="uw-automation-field-note">{AUTOMATION_COPY.archivedSpaceNote}</p>
            )}
          </section>
          <aside className="uw-automation-side">
            <div className="uw-automation-field">
              <span className="uw-automation-field-label">{AUTOMATION_COPY.positionLabel}</span>
              <span className="uw-automation-chip">{AUTOMATION_COPY.localRun}</span>
              <span className="uw-automation-field-note">{AUTOMATION_COPY.localRunHint}</span>
            </div>
            <div className="uw-automation-field">
              <label className="uw-automation-field-label" htmlFor="uw-automation-plan-kind">
                {AUTOMATION_COPY.planLabel}
              </label>
              <Select<PlanKind>
                id="uw-automation-plan-kind"
                value={plan?.kind}
                placeholder={AUTOMATION_COPY.planLabel}
                options={PLAN_KIND_OPTIONS}
                virtual={false}
                onChange={(value) => patchPlan({ kind: value })}
              />
              {plan === null && (
                <p className="uw-automation-field-note">
                  {task?.schedule_text}
                  {task?.schedule_text ? " · " : ""}
                  {AUTOMATION_COPY.keepCurrentPlan}
                </p>
              )}
              {plan !== null && plan.kind !== "interval" && plan.kind !== "once" && (
                <>
                  <label className="uw-automation-field-label" htmlFor="uw-automation-plan-time">
                    {AUTOMATION_COPY.timeLabel}
                  </label>
                  <Input
                    id="uw-automation-plan-time"
                    type="time"
                    value={plan.time}
                    onChange={(event) => patchPlan({ time: event.target.value })}
                  />
                  <label className="uw-automation-field-label" htmlFor="uw-automation-plan-timezone">
                    {AUTOMATION_COPY.timezoneLabel}
                  </label>
                  <Select
                    id="uw-automation-plan-timezone"
                    value={plan.timezone}
                    options={timezoneOptions()}
                    virtual={false}
                    onChange={(value) => patchPlan({ timezone: value })}
                  />
                </>
              )}
              {plan?.kind === "weekly" && (
                <Select
                  aria-label={AUTOMATION_COPY.weekdayLabel}
                  value={plan.weekday}
                  options={WEEKDAY_OPTIONS}
                  virtual={false}
                  onChange={(value) => patchPlan({ weekday: value })}
                />
              )}
              {plan?.kind === "monthly" && (
                <InputNumber
                  aria-label={AUTOMATION_COPY.dayOfMonthLabel}
                  min={1}
                  max={31}
                  value={plan.dayOfMonth}
                  onChange={(value) => patchPlan({ dayOfMonth: typeof value === "number" ? value : 0 })}
                />
              )}
              {plan?.kind === "interval" && (
                <InputNumber
                  aria-label={AUTOMATION_COPY.hoursLabel}
                  min={1}
                  max={720}
                  value={plan.hours}
                  onChange={(value) => patchPlan({ hours: typeof value === "number" ? value : 0 })}
                />
              )}
              {plan?.kind === "once" && (
                <>
                  <Input
                    aria-label={AUTOMATION_COPY.dateLabel}
                    type="date"
                    value={plan.date}
                    onChange={(event) => patchPlan({ date: event.target.value })}
                  />
                  <Input
                    aria-label={AUTOMATION_COPY.onceTimeLabel}
                    type="time"
                    value={plan.onceTime}
                    onChange={(event) => patchPlan({ onceTime: event.target.value })}
                  />
                </>
              )}
            </div>
            <div className="uw-automation-field">
              <div className="uw-automation-field-switch">
                <span className="uw-automation-field-label">{AUTOMATION_COPY.expiryLabel}</span>
                <Switch
                  checked={expiryOn}
                  aria-label={AUTOMATION_COPY.expiryLabel}
                  onChange={(value) => setExpiryOn(value)}
                />
              </div>
              {expiryOn && (
                <Input
                  type="date"
                  aria-label={AUTOMATION_COPY.expiryDateLabel}
                  value={expiryDate}
                  onChange={(event) => setExpiryDate(event.target.value)}
                />
              )}
              <span className="uw-automation-field-note">{AUTOMATION_COPY.expiryHint}</span>
            </div>
            <div className="uw-automation-field">
              <span className="uw-automation-field-label">{AUTOMATION_COPY.outputLabel}</span>
              <Radio.Group
                value={outputMode}
                onChange={(event) => setOutputMode(event.target.value as AutomationOutputMode)}
              >
                <Radio value="new_session">
                  {AUTOMATION_COPY.outputIndependent}
                  <span className="uw-automation-radio-hint">{AUTOMATION_COPY.outputIndependentHint}</span>
                </Radio>
                <Radio value="merged">
                  {AUTOMATION_COPY.outputMerged}
                  <span className="uw-automation-radio-hint">{AUTOMATION_COPY.outputMergedHint}</span>
                </Radio>
              </Radio.Group>
            </div>
            <div className="uw-automation-field">
              <div className="uw-automation-field-switch">
                <span className="uw-automation-field-label">{AUTOMATION_COPY.authLabel}</span>
                <Switch
                  checked={unattended}
                  aria-label={AUTOMATION_COPY.authLabel}
                  onChange={(value) => setUnattended(value)}
                />
              </div>
              <span className="uw-automation-field-note">
                {unattended ? AUTOMATION_COPY.authOnHint : AUTOMATION_COPY.authOffHint}
              </span>
            </div>
            <div className="uw-automation-field">
              <div className="uw-automation-field-switch">
                <span className="uw-automation-field-label">{AUTOMATION_COPY.enabledLabel}</span>
                <Switch
                  checked={enabled}
                  aria-label={AUTOMATION_COPY.enabledLabel}
                  onChange={(value) => setEnabled(value)}
                />
              </div>
              <span className="uw-automation-field-note">{AUTOMATION_COPY.enabledHint}</span>
            </div>
          </aside>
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
        <div className="uw-automation-dialog-foot">
          <Button onClick={onClose}>{AUTOMATION_COPY.cancel}</Button>
          <Button
            type="primary"
            onClick={() => void submit()}
            loading={saving}
            disabled={mode === "edit" && !dirty}
          >
            {mode === "create" ? AUTOMATION_COPY.create : AUTOMATION_COPY.save}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
