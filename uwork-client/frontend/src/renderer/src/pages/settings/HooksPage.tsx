// Hooks 设置页（统一聚合＋用户级增删改，§3.20.8）：按生命周期序事件分组，用户级条目可编辑/删除/启停，
// 插件条目标来源/绑定启停/展开正文/跳详情；用户级整份提交 PUT，保存失败保留草稿＋可重试原因。

import { Button, Input, InputNumber, Modal, Select, Switch } from "antd";
import { DeleteOutlined, EditOutlined } from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useAuthStore } from "../../authStore";
import {
  saveUserHooks,
  useCapabilitiesHooks,
  useUserHooks,
  type HookHandlerDetail,
  type HooksPluginRow,
  type UserHooksDraft,
} from "../../queries/capabilities";
import { accountKey } from "../../queries/keys";
import { IconChevronDown, IconChevronRight } from "../../components/ui/ChevronIcon";
import {
  SettingsCard,
  SettingsIconButton,
  SettingsInlineError,
  SettingsNotice,
  SettingsQueryState,
  SettingsRow,
  SettingsSections,
  SettingsSection,
} from "../../components/settings/SettingsLayout";

export const HOOK_EVENT_ORDER = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PostToolUseFailure",
  "PreCompact",
  "PostCompact",
  "Stop",
  "StopFailure",
  "Interrupt",
  "SessionEnd",
  "Notification",
  "PreModelSwitch",
  "PostModelSwitch",
] as const;

const EXACT_MATCHER_CHARS = /^[A-Za-z0-9_\- ,|]+$/;

interface HookFormFields {
  event: string;
  matcher: string;
  command: string;
  args: string;
  timeout: number | null;
  async: boolean;
}

const EMPTY_FORM: HookFormFields = {
  event: "PreToolUse", matcher: "", command: "", args: "", timeout: null, async: false,
};

function errorText(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "操作未完成，请稍后重试。";
}

function cloneDraft(draft: UserHooksDraft): UserHooksDraft {
  return JSON.parse(JSON.stringify(draft)) as UserHooksDraft;
}

function commandSummary(handler: HookHandlerDetail): string {
  const base = handler.command || "(空命令)";
  return handler.args.length > 0 ? `${base} ${handler.args.join(" ")}` : base;
}

/** 表单字段级校验（与服务端同规则双重校验）：命令非空/exec 单 token/timeout 1–600/matcher 语法。 */
function validateForm(fields: HookFormFields): Record<string, string> {
  const errors: Record<string, string> = {};
  const command = fields.command.trim();
  const args = fields.args.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  if (command === "") {
    errors.command = "命令不能为空";
  } else if (args.length > 0) {
    if (/\s/.test(command)) {
      errors.command = "带参数时命令须为单个可执行名（不含空格）";
    } else if (command.startsWith("./")) {
      const rest = command.slice(2);
      if (rest === "" || rest.startsWith("/") || rest.split("/").includes("..")) {
        errors.command = "相对路径须留在 hooks 目录内（不含 ..）";
      }
    }
  }
  if (fields.timeout !== null && (!Number.isInteger(fields.timeout)
    || fields.timeout < 1 || fields.timeout > 600)) {
    errors.timeout = "超时须为 1–600 的整数";
  }
  const matcher = fields.matcher.trim();
  if (matcher !== "" && matcher !== "*" && !EXACT_MATCHER_CHARS.test(matcher)) {
    try {
      new RegExp(matcher);
    } catch {
      errors.matcher = "匹配规则正则非法";
    }
  }
  return errors;
}

/** 删除 handler 后按新位置重算启停位置键（保留仍存在的启停位）。 */
function shiftState(
  state: Record<string, boolean>, event: string, gi: number, hi: number, removeGroup: boolean,
): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(state)) {
    const [e, g, h] = key.split(":");
    if (e !== event) { next[key] = value; continue; }
    const gIdx = Number(g);
    const hIdx = Number(h);
    if (removeGroup) {
      if (gIdx === gi) continue;
      next[gIdx > gi ? `${e}:${gIdx - 1}:${hIdx}` : key] = value;
    } else {
      if (gIdx !== gi) { next[key] = value; continue; }
      if (hIdx === hi) continue;
      next[hIdx > hi ? `${e}:${gIdx}:${hIdx - 1}` : key] = value;
    }
  }
  return next;
}

interface EditTarget { event: string; group: number; handler: number }

function HookFormModal({
  open, editing, draft, onClose, onSubmit,
}: {
  open: boolean;
  editing: EditTarget | null;
  draft: UserHooksDraft;
  onClose: () => void;
  onSubmit: (fields: HookFormFields, editing: EditTarget | null) => void;
}) {
  const [fields, setFields] = useState<HookFormFields>(EMPTY_FORM);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (editing === null) {
      setFields(EMPTY_FORM);
      return;
    }
    const group = draft.hooks[editing.event]?.[editing.group];
    const raw = group?.hooks[editing.handler] ?? {};
    const args = Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === "string") : [];
    setFields({
      event: editing.event,
      matcher: typeof group?.matcher === "string" ? group.matcher : "",
      command: typeof raw.command === "string" ? raw.command : "",
      args: args.join("\n"),
      timeout: typeof raw.timeout === "number" ? raw.timeout : null,
      async: raw.async === true,
    });
  }, [open, editing, draft]);

  const patch = (next: Partial<HookFormFields>): void => {
    setFields((prev) => ({ ...prev, ...next }));
    setErrors({});
  };

  const submit = (): void => {
    const found = validateForm(fields);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      return;
    }
    onSubmit(fields, editing);
  };

  return (
    <Modal
      open={open}
      title={editing === null ? "新增钩子" : "编辑钩子"}
      onCancel={onClose}
      onOk={submit}
      okText="保存"
      cancelText="取消"
      destroyOnHidden
    >
      <div className="uw-hook-form">
        <label className="uw-hook-form-field">
          <span>事件</span>
          <Select
            aria-label="事件"
            value={fields.event}
            disabled={editing !== null}
            options={HOOK_EVENT_ORDER.map((event) => ({ value: event, label: event }))}
            onChange={(value) => patch({ event: value })}
          />
        </label>
        <label className="uw-hook-form-field">
          <span>匹配规则</span>
          <Input
            aria-label="匹配规则"
            value={fields.matcher}
            placeholder="留空匹配全部；如 Write 或 mcp__memory__.*"
            aria-invalid={errors.matcher !== undefined || undefined}
            onChange={(e) => patch({ matcher: e.target.value })}
          />
          {errors.matcher !== undefined && <span role="alert" className="uw-hook-form-error">{errors.matcher}</span>}
        </label>
        <label className="uw-hook-form-field">
          <span>命令</span>
          <Input
            aria-label="命令"
            value={fields.command}
            placeholder="shell 命令串，或可执行名（配合参数）"
            aria-invalid={errors.command !== undefined || undefined}
            onChange={(e) => patch({ command: e.target.value })}
          />
          {errors.command !== undefined && <span role="alert" className="uw-hook-form-error">{errors.command}</span>}
        </label>
        <label className="uw-hook-form-field">
          <span>参数</span>
          <Input.TextArea
            aria-label="参数"
            value={fields.args}
            autoSize={{ minRows: 2, maxRows: 5 }}
            placeholder="每行一个参数；留空＝shell 形态"
            onChange={(e) => patch({ args: e.target.value })}
          />
        </label>
        <label className="uw-hook-form-field">
          <span>超时（秒）</span>
          <InputNumber
            aria-label="超时"
            value={fields.timeout}
            min={1}
            max={600}
            placeholder="默认 600（UserPromptSubmit 30）"
            aria-invalid={errors.timeout !== undefined || undefined}
            onChange={(value) => patch({ timeout: value })}
          />
          {errors.timeout !== undefined && <span role="alert" className="uw-hook-form-error">{errors.timeout}</span>}
        </label>
        <label className="uw-hook-form-field uw-hook-form-inline">
          <span>后台运行</span>
          <Switch
            aria-label="后台运行"
            checked={fields.async}
            onChange={(checked) => patch({ async: checked })}
          />
        </label>
      </div>
    </Modal>
  );
}

export function HooksPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const hooks = useCapabilitiesHooks();
  const userHooks = useUserHooks();
  const [draftState, setDraftState] = useState<UserHooksDraft | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [failedDraft, setFailedDraft] = useState<UserHooksDraft | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ row: HooksPluginRow; checked: boolean } | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<
    { event: string; gi: number; hi: number; summary: string } | null
  >(null);

  useEffect(() => {
    setDraftState(null);
    setSaveError(null);
    setFailedDraft(null);
  }, [accountId]);

  const baseline: UserHooksDraft = userHooks.data ?? { hooks: {}, state: {} };
  const draft = draftState ?? baseline;
  // 用户级写面门控于用户配置查询：未加载/失败时禁止整份 PUT，防空基线覆盖真实配置（防覆盖先例）
  const userReady = userHooks.isSuccess;
  const userLocked = !userReady || saving;

  const invalidate = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: accountKey(accountId, "capabilities-hooks") }),
      queryClient.invalidateQueries({ queryKey: accountKey(accountId, "capabilities-hooks-user") }),
    ]);
  };

  const saveDraft = async (next: UserHooksDraft): Promise<void> => {
    setDraftState(next);
    setSaveError(null);
    setFailedDraft(null);
    setSaving(true);
    try {
      await saveUserHooks(next);
      setDraftState(null);
      await invalidate();
    } catch (error) {
      setSaveError(errorText(error));
      setFailedDraft(next);
    } finally {
      setSaving(false);
    }
  };

  const submitForm = (fields: HookFormFields, target: EditTarget | null): void => {
    const next = cloneDraft(draft);
    const args = fields.args.split("\n").map((l) => l.trim()).filter((l) => l !== "");
    const matcher = fields.matcher.trim();
    const handler: Record<string, unknown> = { type: "command", command: fields.command.trim() };
    if (args.length > 0) handler.args = args;
    if (fields.timeout !== null) handler.timeout = fields.timeout;
    if (fields.async) handler.async = true;
    if (target === null) {
      const groups = next.hooks[fields.event] ?? [];
      groups.push({ ...(matcher !== "" ? { matcher } : {}), hooks: [handler] });
      next.hooks[fields.event] = groups;
    } else {
      const group = next.hooks[target.event]?.[target.group];
      if (group !== undefined) {
        if (matcher !== "") group.matcher = matcher;
        else delete group.matcher;
        // 合并保留手改 handler 的额外键，仅覆盖表单管理字段；清空项删除而非留旧值
        const existing = group.hooks[target.handler];
        const merged: Record<string, unknown> = {
          ...(typeof existing === "object" && existing !== null && !Array.isArray(existing)
            ? existing as Record<string, unknown>
            : {}),
          ...handler,
        };
        if (args.length === 0) delete merged.args;
        if (fields.timeout === null) delete merged.timeout;
        if (!fields.async) delete merged.async;
        group.hooks[target.handler] = merged;
      }
    }
    setModalOpen(false);
    setEditing(null);
    void saveDraft(next);
  };

  const toggleUser = (event: string, gi: number, hi: number, enabled: boolean): void => {
    const next = cloneDraft(draft);
    const key = `${event}:${gi}:${hi}`;
    if (enabled) delete next.state[key];
    else next.state[key] = false;
    void saveDraft(next);
  };

  const deleteUser = (event: string, gi: number, hi: number): void => {
    const next = cloneDraft(draft);
    const groups = next.hooks[event];
    if (groups === undefined) return;
    groups[gi].hooks.splice(hi, 1);
    const removeGroup = groups[gi].hooks.length === 0;
    if (removeGroup) groups.splice(gi, 1);
    if (groups.length === 0) delete next.hooks[event];
    next.state = shiftState(next.state, event, gi, hi, removeGroup);
    void saveDraft(next);
  };

  const togglePlugin = async (row: HooksPluginRow, checked: boolean): Promise<void> => {
    setToggling(row.binding_id);
    setActionError(null);
    try {
      const result = await window.uwork.capabilities.setEnabled(row.binding_id, checked);
      if (result.status === 200) await invalidate();
      else setActionError({ row, checked });
    } catch {
      setActionError({ row, checked });
    } finally {
      setToggling(null);
    }
  };

  const userRow = hooks.data?.hooks.find((row) => row.source === "user");
  const pluginRows = hooks.data?.hooks.filter((row) => row.source === "plugin") ?? [];

  return (
    <SettingsSections data-testid="hooks-page">
      <div className="uw-hooks-toolbar">
        <Button type="primary" disabled={userLocked} onClick={() => { setEditing(null); setModalOpen(true); }}>
          新增钩子
        </Button>
      </div>
      {userHooks.isError && (
        <SettingsSection title="提示">
          <SettingsCard>
            <SettingsInlineError onRetry={() => void userHooks.refetch()}>
              用户级 hooks 读取失败，请重试后再编辑。
            </SettingsInlineError>
          </SettingsCard>
        </SettingsSection>
      )}
      {actionError !== null && (
        <SettingsSection title="提示">
          <SettingsCard>
            <SettingsInlineError onRetry={() => void togglePlugin(actionError.row, actionError.checked)}>
              Hooks 启停失败，请重试。
            </SettingsInlineError>
          </SettingsCard>
        </SettingsSection>
      )}
      {saveError !== null && (
        <SettingsSection title="提示">
          <SettingsCard>
            <SettingsInlineError onRetry={failedDraft === null ? undefined : () => void saveDraft(failedDraft)}>
              保存失败：{saveError}
            </SettingsInlineError>
          </SettingsCard>
        </SettingsSection>
      )}
      <SettingsQueryState
        query={hooks}
        empty={(data) => data.hooks.every((row) => row.events.length === 0) && data.skipped.length === 0}
        emptyText="暂无已配置的 hooks"
      >
        {(data) => (
          <>
            {data.skipped.length > 0 && (
              <SettingsSection title="未生效">
                <SettingsCard>
                  <SettingsNotice tone="warning" title="部分 hooks 配置未生效">
                    <ul className="uw-hooks-skipped">
                      {data.skipped.map((item) => <li key={item}>{item}</li>)}
                    </ul>
                  </SettingsNotice>
                </SettingsCard>
              </SettingsSection>
            )}
            {HOOK_EVENT_ORDER.map((event) => {
              const userHandlers = userRow?.events.find((e) => e.event === event)?.handlers ?? [];
              const eventPlugins = pluginRows.filter((row) => row.events.some((e) => e.event === event));
              if (userHandlers.length === 0 && eventPlugins.length === 0) return null;
              return (
                <SettingsSection key={event} title={event}>
                  <SettingsCard>
                    {userHandlers.map((handler) => {
                      if (typeof handler.group !== "number" || typeof handler.handler !== "number") {
                        return null;
                      }
                      const gi = handler.group;
                      const hi = handler.handler;
                      const enabled = draft.state[`${event}:${gi}:${hi}`] !== false;
                      const summary = commandSummary(handler);
                      return (
                        <SettingsRow
                          key={`user:${event}:${gi}:${hi}`}
                          title={summary}
                          description={(
                            <>
                              <span className="uw-hooks-source">用户级</span>
                              {handler.matcher !== null && <span> · 匹配 {handler.matcher}</span>}
                              <span> · 超时 {handler.timeout}s</span>
                              {handler.async && <span> · 后台</span>}
                            </>
                          )}
                          control={(
                            <div className="uw-hooks-row-actions">
                              <Switch
                                size="small"
                                aria-label={`启用用户级钩子 ${summary}`}
                                checked={enabled}
                                disabled={userLocked}
                                loading={saving}
                                onChange={(checked) => toggleUser(event, gi, hi, checked)}
                              />
                              <SettingsIconButton
                                label={`编辑钩子 ${summary}`}
                                icon={<EditOutlined aria-hidden />}
                                disabled={userLocked}
                                onClick={() => { setEditing({ event, group: gi, handler: hi }); setModalOpen(true); }}
                              />
                              <SettingsIconButton
                                label={`删除钩子 ${summary}`}
                                icon={<DeleteOutlined aria-hidden />}
                                disabled={userLocked}
                                onClick={() => setDeleteTarget({ event, gi, hi, summary })}
                              />
                            </div>
                          )}
                        />
                      );
                    })}
                    {eventPlugins.map((row) => {
                      const title = row.display_name || row.plugin_name || row.plugin_id;
                      const pluginDisabled = !row.plugin_enabled;
                      const isOpen = expanded.has(row.binding_id);
                      const handlers = row.events.find((e) => e.event === event)?.handlers ?? [];
                      return (
                        <div key={`${event}:${row.plugin_id}`}>
                          <SettingsRow
                            title={`插件 · ${title}`}
                            description={(
                              <>
                                <span>{handlers.length} 个处理器</span>
                                {pluginDisabled && <span> · 插件已停用，启用插件后生效</span>}
                              </>
                            )}
                            control={(
                              <div className="uw-hooks-row-actions">
                                <Switch
                                  size="small"
                                  aria-label={`启用 ${title} 的 hooks`}
                                  checked={row.binding_enabled}
                                  disabled={pluginDisabled || toggling === row.binding_id}
                                  loading={toggling === row.binding_id}
                                  onChange={(checked) => void togglePlugin(row, checked)}
                                />
                                <SettingsIconButton
                                  label={isOpen ? `收起 ${title} 正文` : `展开 ${title} 正文`}
                                  icon={isOpen ? <IconChevronDown aria-hidden /> : <IconChevronRight aria-hidden />}
                                  onClick={() => setExpanded((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(row.binding_id)) next.delete(row.binding_id);
                                    else next.add(row.binding_id);
                                    return next;
                                  })}
                                />
                                <Button
                                  size="small"
                                  type="link"
                                  onClick={() => navigate(`/capabilities/plugin/${encodeURIComponent(row.plugin_id)}`)}
                                >
                                  详情
                                </Button>
                              </div>
                            )}
                          />
                          {isOpen && (
                            <ul className="uw-hooks-body">
                              {handlers.map((handler, index) => (
                                <li key={index}>{commandSummary(handler)}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                  </SettingsCard>
                </SettingsSection>
              );
            })}
          </>
        )}
      </SettingsQueryState>
      <HookFormModal
        open={modalOpen}
        editing={editing}
        draft={draft}
        onClose={() => { setModalOpen(false); setEditing(null); }}
        onSubmit={submitForm}
      />
      <Modal
        open={deleteTarget !== null}
        title="删除钩子？"
        okText="确认删除"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        onOk={() => {
          if (deleteTarget !== null) {
            deleteUser(deleteTarget.event, deleteTarget.gi, deleteTarget.hi);
          }
          setDeleteTarget(null);
        }}
        onCancel={() => setDeleteTarget(null)}
      >
        删除「{deleteTarget?.summary}」后立即保存生效，无法恢复。
      </Modal>
    </SettingsSections>
  );
}

export default HooksPage;