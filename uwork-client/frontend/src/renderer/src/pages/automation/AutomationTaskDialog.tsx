import { QuestionCircleOutlined } from "@ant-design/icons";
import { Button, Collapse, Input, InputNumber, Modal, Radio, Select, Switch, Tooltip, Typography } from "antd";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  AutomationOutputMode,
  AutomationSchedule,
  AutomationTaskView,
  AutomationTemplateView,
  AutomationUpdateInput,
} from "../../api";
import { ModelManagementModal } from "../../components/models/ModelManagementModal";
import { DatePickerField, TimePickerField } from "../../components/ui/DateTimePicker";
import { ModelPicker, hiddenModelIdsOf, type ModelPolicySpace } from "../../components/ModelPicker";
import { WorkspacePicker, type PickerSpace } from "../../components/WorkspacePicker";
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
import { useOrgMe } from "../../queries/identity";
import { useModelCatalog, useModelPreferences } from "../../queries/settings";
import { useArchivedSpaces, useWorkspaceFolderQueries, useWorkspaces } from "../../queries/workspace";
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

function FieldHelp({ label, hint }: { label: string; hint: ReactNode }) {
  return (
    <Tooltip title={hint} trigger={["hover", "focus"]}>
      <button type="button" className="uw-automation-help" aria-label={`${label}说明`}>
        <QuestionCircleOutlined aria-hidden />
      </button>
    </Tooltip>
  );
}

export function AutomationTaskDialog({
  open, mode, task, template, onClose, onSaved,
}: AutomationTaskDialogProps) {
  const spaces = useWorkspaces();
  const editingTask = mode === "edit" ? task : undefined;
  const activeSpaces = spaces.data ?? [];
  const folderQueries = useWorkspaceFolderQueries(activeSpaces);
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
  const preferences = useModelPreferences();
  const orgQuery = useOrgMe();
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
  const [modelManageOpen, setModelManageOpen] = useState(false);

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
    setModelManageOpen(false);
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

  const hiddenModelIds = useMemo(
    () => hiddenModelIdsOf(preferences.data?.overrides),
    [preferences.data],
  );

  const selectedSpace = activeSpaces.find((space) => space.id === spaceId);
  const org = orgQuery.data?.body as
    | { organization?: { id?: string } | null; allowed_model_ids?: string[] | null }
    | undefined;
  const policySpace: ModelPolicySpace | undefined = selectedSpace === undefined ? undefined : {
    id: selectedSpace.id,
    name: selectedSpace.name,
    owner_type: selectedSpace.owner_type,
    owner_id: selectedSpace.owner_id,
    allowed_model_ids: selectedSpace.owner_type === "organization"
      && selectedSpace.owner_id === org?.organization?.id ? org?.allowed_model_ids : undefined,
  };

  const pickerSpaces: PickerSpace[] = activeSpaces.map((space, index) => {
    const query = folderQueries[index];
    const folders = query?.data ?? [];
    const primary = folders.find((folder) => folder.is_primary) ?? folders[0];
    return {
      id: space.id,
      name: space.name,
      icon: space.icon,
      color: space.color,
      updated_at: space.updated_at,
      folderPath: primary?.real_path ?? null,
      folderAvailable: query?.isPending || query?.isError
        ? null
        : primary ? primary.available : true,
    };
  });
  if (originalSpaceMissing && editingTask !== undefined) {
    pickerSpaces.push({
      id: editingTask.space_id,
      name: `${archivedOriginal?.name ?? AUTOMATION_COPY.archivedSpaceUnknown}（${AUTOMATION_COPY.archivedSpaceTag}）`,
      icon: null,
      color: null,
      updated_at: "",
      folderPath: null,
      folderAvailable: false,
      disabledReason: AUTOMATION_COPY.archivedSpaceNote,
    });
  }

  const modelCatalogUnavailable = models.isError || models.data?.overlay_available === false;
  const visibleModels = modelCatalogUnavailable ? [] : models.data?.models ?? [];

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

  const calendarPlan = plan !== null && plan.kind !== "interval" && plan.kind !== "once";

  return (
    <>
      <Modal
        open={open}
        title={mode === "create" ? AUTOMATION_COPY.createTitle : AUTOMATION_COPY.editTitle}
        onCancel={onClose}
        footer={null}
        destroyOnHidden
        centered
        width={1000}
      >
        <div className="uw-automation-dialog">
          <div className="uw-automation-dialog-body">
            <section className="uw-automation-main" aria-label="任务内容">
              <div className="uw-automation-main-field">
                <label className="uw-automation-main-label" htmlFor="uw-automation-name">
                  {AUTOMATION_COPY.nameLabel}
                  <span className="uw-automation-required" aria-hidden="true">*</span>
                </label>
                <Input
                  id="uw-automation-name"
                  className="uw-automation-name"
                  value={name}
                  placeholder={AUTOMATION_COPY.namePlaceholder}
                  aria-label={AUTOMATION_COPY.nameLabel}
                  aria-required="true"
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="uw-automation-main-field uw-automation-main-field-prompt">
                <label className="uw-automation-main-label" htmlFor="uw-automation-prompt">
                  {AUTOMATION_COPY.promptLabel}
                  <span className="uw-automation-required" aria-hidden="true">*</span>
                </label>
                <Input.TextArea
                  id="uw-automation-prompt"
                  className="uw-automation-prompt"
                  value={prompt}
                  placeholder={AUTOMATION_COPY.promptPlaceholder}
                  aria-label={AUTOMATION_COPY.promptLabel}
                  aria-required="true"
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </div>
              <div className="uw-automation-main-bar">
                <WorkspacePicker
                  spaces={pickerSpaces}
                  value={spaceId}
                  allowNone={false}
                  loading={spaces.isPending}
                  loadError={spaces.isError}
                  onRetry={() => void spaces.refetch()}
                  onChange={(value) => { if (value !== null) setSpaceId(value); }}
                  onRenamed={() => void spaces.refetch()}
                  onCreated={() => void spaces.refetch()}
                />
                <div className="uw-automation-bar-spacer" />
                <ModelPicker
                  models={visibleModels}
                  value={modelId}
                  onChange={setModelId}
                  defaultOptionLabel={AUTOMATION_COPY.modelDefault}
                  hiddenModelIds={hiddenModelIds}
                  loading={models.isPending}
                  catalogUnavailable={modelCatalogUnavailable}
                  space={policySpace}
                  onManage={() => setModelManageOpen(true)}
                />
              </div>
              {originalSpaceMissing && spaceId === editingTask?.space_id && (
                <p className="uw-automation-field-note">{AUTOMATION_COPY.archivedSpaceNote}</p>
              )}
            </section>
            <aside className="uw-automation-side">
              <div className="uw-automation-field">
                <label className="uw-automation-field-label" htmlFor="uw-automation-plan-kind">
                  {AUTOMATION_COPY.planLabel}
                </label>
                <div className="uw-automation-plan-row">
                  <Select<PlanKind>
                    id="uw-automation-plan-kind"
                    className="uw-automation-plan-kind"
                    value={plan?.kind}
                    placeholder={AUTOMATION_COPY.planLabel}
                    options={PLAN_KIND_OPTIONS}
                    virtual={false}
                    onChange={(value) => patchPlan({ kind: value })}
                  />
                  {plan?.kind === "weekly" && (
                    <Select
                      className="uw-automation-plan-weekday"
                      aria-label={AUTOMATION_COPY.weekdayLabel}
                      value={plan.weekday}
                      options={WEEKDAY_OPTIONS}
                      virtual={false}
                      onChange={(value) => patchPlan({ weekday: value })}
                    />
                  )}
                  {plan?.kind === "monthly" && (
                    <InputNumber
                      className="uw-automation-plan-day"
                      aria-label={AUTOMATION_COPY.dayOfMonthLabel}
                      min={1}
                      max={31}
                      suffix="日"
                      value={plan.dayOfMonth}
                      onChange={(value) => patchPlan({ dayOfMonth: typeof value === "number" ? value : 0 })}
                    />
                  )}
                  {plan?.kind === "interval" && (
                    <InputNumber
                      className="uw-automation-plan-hours"
                      aria-label={AUTOMATION_COPY.hoursLabel}
                      min={1}
                      max={720}
                      suffix="小时"
                      value={plan.hours}
                      onChange={(value) => patchPlan({ hours: typeof value === "number" ? value : 0 })}
                    />
                  )}
                  {plan?.kind === "once" && (
                    <DatePickerField
                      className="uw-automation-plan-date"
                      label={AUTOMATION_COPY.dateLabel}
                      value={plan.date}
                      onChange={(next) => patchPlan({ date: next })}
                    />
                  )}
                  {calendarPlan && plan !== null && (
                    <TimePickerField
                      className="uw-automation-plan-time"
                      label={AUTOMATION_COPY.timeLabel}
                      value={plan.time}
                      onChange={(next) => patchPlan({ time: next })}
                    />
                  )}
                  {plan?.kind === "once" && (
                    <TimePickerField
                      className="uw-automation-plan-time"
                      label={AUTOMATION_COPY.onceTimeLabel}
                      value={plan.onceTime}
                      onChange={(next) => patchPlan({ onceTime: next })}
                    />
                  )}
                </div>
                {calendarPlan && plan !== null && (
                  <div className="uw-automation-plan-zone-row">
                    <span className="uw-automation-plan-zone-label">{AUTOMATION_COPY.timezoneLabel}</span>
                    <Select
                      className="uw-automation-plan-zone"
                      aria-label={AUTOMATION_COPY.timezoneLabel}
                      value={plan.timezone}
                      options={timezoneOptions()}
                      virtual={false}
                      onChange={(value) => patchPlan({ timezone: value })}
                    />
                  </div>
                )}
                {plan === null && (
                  <p className="uw-automation-field-note">
                    {task?.schedule_text}
                    {task?.schedule_text ? " · " : ""}
                    {AUTOMATION_COPY.keepCurrentPlan}
                  </p>
                )}
              </div>
              <div className="uw-automation-field">
                <div className="uw-automation-field-switch">
                  <span className="uw-automation-field-title">
                    <span className="uw-automation-field-label">{AUTOMATION_COPY.expiryLabel}</span>
                    <FieldHelp label={AUTOMATION_COPY.expiryLabel} hint={AUTOMATION_COPY.expiryHint} />
                  </span>
                  <Switch
                    checked={expiryOn}
                    aria-label={AUTOMATION_COPY.expiryLabel}
                    onChange={(value) => setExpiryOn(value)}
                  />
                </div>
                {expiryOn && (
                  <DatePickerField
                    label={AUTOMATION_COPY.expiryDateLabel}
                    value={expiryDate}
                    onChange={setExpiryDate}
                  />
                )}
              </div>
              <div className="uw-automation-field">
                <span className="uw-automation-field-title">
                  <span className="uw-automation-field-label">{AUTOMATION_COPY.outputLabel}</span>
                  <FieldHelp
                    label={AUTOMATION_COPY.outputLabel}
                    hint={(
                      <>
                        <div>{`${AUTOMATION_COPY.outputIndependent}：${AUTOMATION_COPY.outputIndependentHint}`}</div>
                        <div>{`${AUTOMATION_COPY.outputMerged}：${AUTOMATION_COPY.outputMergedHint}`}</div>
                      </>
                    )}
                  />
                </span>
                <Radio.Group
                  value={outputMode}
                  onChange={(event) => setOutputMode(event.target.value as AutomationOutputMode)}
                >
                  <Radio value="new_session">{AUTOMATION_COPY.outputIndependent}</Radio>
                  <Radio value="merged">{AUTOMATION_COPY.outputMerged}</Radio>
                </Radio.Group>
              </div>
              <div className="uw-automation-field-switch">
                <span className="uw-automation-field-title">
                  <span className="uw-automation-field-label">{AUTOMATION_COPY.authLabel}</span>
                  <FieldHelp
                    label={AUTOMATION_COPY.authLabel}
                    hint={unattended ? AUTOMATION_COPY.authOnHint : AUTOMATION_COPY.authOffHint}
                  />
                </span>
                <Switch
                  checked={unattended}
                  aria-label={AUTOMATION_COPY.authLabel}
                  onChange={(value) => setUnattended(value)}
                />
              </div>
              <div className="uw-automation-field-switch">
                <span className="uw-automation-field-title">
                  <span className="uw-automation-field-label">{AUTOMATION_COPY.enabledLabel}</span>
                  <FieldHelp label={AUTOMATION_COPY.enabledLabel} hint={AUTOMATION_COPY.enabledHint} />
                </span>
                <Switch
                  checked={enabled}
                  aria-label={AUTOMATION_COPY.enabledLabel}
                  onChange={(value) => setEnabled(value)}
                />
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
      {modelManageOpen && (
        <ModelManagementModal open onClose={() => setModelManageOpen(false)} />
      )}
    </>
  );
}
