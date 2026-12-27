import { CloseCircleOutlined, EditOutlined, ReloadOutlined } from "@ant-design/icons";
import { App, Button, Input, Modal, Select } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  useResetShortcut,
  useResetShortcuts,
  useSetShortcuts,
  useShortcuts,
} from "../../queries/basicSettings";
import { findShortcutConflicts, isMacPlatform, keyNameFromCode, platformKey } from "../../../../shared/basic-settings";
import type { ShortcutCommandView } from "../../api";
import {
  Keycaps,
  SettingsCard,
  SettingsIconButton,
  SettingsInlineError,
  SettingsRow,
  SettingsSections,
  SettingsSection,
  SettingsSkeletonRows,
  shortcutDisplayText,
} from "../../components/settings/SettingsLayout";

/** 键事件 → 规范键串（Meta/Ctrl 按事件原样记录，展示层再映射为平台主修饰键；主键优先取物理键位）。 */
function comboFromEvent(event: ReactKeyboardEvent): string | null {
  const key = event.key;
  if (key === "Control" || key === "Shift" || key === "Alt" || key === "Meta") return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Meta");
  const named = keyNameFromCode(event.code)
    ?? (key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key);
  parts.push(named);
  return parts.join("+");
}

function overridesOf(commands: ShortcutCommandView[]): Record<string, string | null> {
  const overrides: Record<string, string | null> = {};
  for (const command of commands) {
    if (command.customized) overrides[command.id] = command.keys;
  }
  return overrides;
}

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}

interface ActionError {
  message: string;
  retry?: () => void;
}

/**
 * 快捷键页（US-CLI-202；§11.18.3）。
 *
 * 列表展示完整最终生效表（默认＋override）；改键在弹窗内录入并单条保存，
 * 恢复默认与清除点击立即生效；冲突与保留键由主进程按最终生效表判定并回抛，
 * 失败时保留旧键位且不部分改键。
 */
export function ShortcutsPage() {
  const { modal } = App.useApp();
  const { data, isPending, error, refetch, isFetching } = useShortcuts();
  const setShortcuts = useSetShortcuts();
  const resetOne = useResetShortcut();
  const resetAll = useResetShortcuts();
  const [keyword, setKeyword] = useState("");
  const [editing, setEditing] = useState<ShortcutCommandView | null>(null);
  const [draftKeys, setDraftKeys] = useState<string | null>(null);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ActionError | null>(null);
  const captureRef = useRef<HTMLDivElement | null>(null);
  const lockedRef = useRef(false);

  useEffect(() => {
    if (editing === null) return;
    const timer = window.setTimeout(() => captureRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [editing]);

  const commands = useMemo(() => {
    const list = data?.commands ?? [];
    const trimmed = keyword.trim();
    if (trimmed === "") return list;
    const needle = trimmed.toLowerCase();
    return list.filter((command) =>
      command.label.includes(trimmed)
      || command.id.includes(trimmed)
      || (command.keys ?? "").toLowerCase().includes(needle)
      || shortcutDisplayText(command.keys).toLowerCase().includes(needle),
    );
  }, [data, keyword]);

  if (isPending) {
    return (
      <SettingsSections data-testid="shortcuts-settings">
        <SettingsCard><SettingsSkeletonRows rows={3} /></SettingsCard>
      </SettingsSections>
    );
  }
  if (error !== null || data === undefined) {
    return (
      <SettingsSections data-testid="shortcuts-settings">
        <SettingsCard>
          <SettingsRow
            title="快捷键"
            control={<SettingsInlineError onRetry={() => void refetch()}>快捷键读取失败</SettingsInlineError>}
          />
        </SettingsCard>
      </SettingsSections>
    );
  }

  const customizedCount = data.commands.filter((command) => command.customized).length;
  const platform = isMacPlatform() ? "darwin" : "win32";
  // mutation 与后续失效 refetch 期间列表仍是旧快照，任一手势都不得据其写整表
  const locked = setShortcuts.isPending || resetOne.isPending || resetAll.isPending || isFetching;
  lockedRef.current = locked;

  const openEdit = (command: ShortcutCommandView) => {
    if (locked) return;
    setEditing(command);
    setDraftKeys(null);
    setRecordError(null);
    setModalError(null);
  };
  const closeEdit = () => {
    if (setShortcuts.isPending) return;
    setEditing(null);
    setDraftKeys(null);
    setRecordError(null);
    setModalError(null);
  };
  const saveEdit = async () => {
    if (locked || editing === null || draftKeys === null) return;
    setModalError(null);
    const overrides = overridesOf(data.commands);
    // 录入事件按原键记录（macOS 的 Cmd 记为 Meta、Windows 的 Ctrl 记为 Ctrl），与默认键比较须按平台归一
    if (platformKey(draftKeys, platform) === platformKey(editing.defaultKeys, platform)) {
      delete overrides[editing.id];
    } else {
      overrides[editing.id] = draftKeys;
    }
    try {
      await setShortcuts.mutateAsync({ overrides, send_mode: data.send_mode });
      setEditing(null);
      setDraftKeys(null);
      setRecordError(null);
    } catch (saveError) {
      setModalError(failureMessage(saveError, "快捷键保存失败，请重试。"));
    }
  };
  const onCaptureKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeEdit();
      return;
    }
    if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      event.stopPropagation();
      setDraftKeys(null);
      setRecordError(null);
      return;
    }
    event.stopPropagation();
    if (["Control", "Shift", "Alt", "Meta"].includes(event.key)) return;
    event.preventDefault();
    const combo = comboFromEvent(event);
    if (combo === null) return;
    const bareKey = keyNameFromCode(event.code)
      ?? (event.key === " " ? "Space" : event.key.length === 1 ? event.key.toUpperCase() : event.key);
    if (combo === bareKey) {
      setRecordError("单字符主键需要搭配修饰键。");
      return;
    }
    setDraftKeys(combo);
    setRecordError(null);
  };
  const clearCommand = (command: ShortcutCommandView) => {
    if (locked) return;
    setActionError(null);
    const overrides = overridesOf(data.commands);
    overrides[command.id] = null;
    setShortcuts.mutate({ overrides, send_mode: data.send_mode }, {
      onError: (clearError) => setActionError({
        message: failureMessage(clearError, "清除快捷键失败，请重试。"),
      }),
    });
  };
  const resetCommand = (command: ShortcutCommandView) => {
    if (locked) return;
    setActionError(null);
    const nextOverrides = overridesOf(data.commands);
    delete nextOverrides[command.id];
    const conflicts = findShortcutConflicts(nextOverrides, platform);
    if (conflicts.length > 0) {
      setActionError({
        message: `恢复默认会造成键位冲突：${conflicts.map((item) => shortcutDisplayText(item.keys)).join("；")}`,
      });
      return;
    }
    resetOne.mutate(command.id, {
      onError: (resetError) => setActionError({
        message: failureMessage(resetError, "恢复默认失败，请重试。"),
      }),
    });
  };
  const resetAllWithConfirm = () => {
    if (locked) return;
    modal.confirm({
      title: "全部恢复默认",
      content: "将清除所有自定义快捷键并恢复默认键位，是否继续？",
      okText: "恢复默认",
      cancelText: "取消",
      onOk: async () => {
        if (lockedRef.current) return;
        setActionError(null);
        try {
          await resetAll.mutateAsync();
        } catch (resetError) {
          setActionError({
            message: failureMessage(resetError, "全部恢复默认失败，请重试。"),
          });
        }
      },
    });
  };
  const changeSendMode = (next: string) => {
    if (locked) return;
    setActionError(null);
    setShortcuts.mutate({ overrides: overridesOf(data.commands), send_mode: next }, {
      onError: (saveError) => setActionError({
        message: failureMessage(saveError, "发送方式保存失败，请重试。"),
        retry: () => changeSendMode(next),
      }),
    });
  };
  const conflicts = data.conflicts ?? [];

  return (
    <SettingsSections data-testid="shortcuts-settings">
      {actionError !== null && (
        <SettingsInlineError onRetry={actionError.retry}>{actionError.message}</SettingsInlineError>
      )}
      {conflicts.length > 0 && (
        <p className="uw-settings-inline-note uw-settings-warning-text" role="status">
          存在键位冲突：{conflicts.map((conflict) => shortcutDisplayText(conflict.keys)).join("；")}
        </p>
      )}
      <SettingsSection title="输入">
        <SettingsCard>
          <SettingsRow
            title="发送方式"
            description="仅影响发送框；输入法组字与候选窗口仍按系统行为处理。"
            control={(
              <Select
                id="shortcuts-send-mode"
                aria-label="发送方式"
                value={data.send_mode}
                loading={setShortcuts.isPending}
                disabled={locked}
                onChange={changeSendMode}
                options={[
                  { value: "enter", label: "Enter 发送" },
                  { value: "modifier_enter", label: `${shortcutDisplayText("Mod+Enter")} 发送` },
                ]}
              />
            )}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="快捷键">
        <div className="uw-settings-toolbar">
          <Input
            aria-label="搜索快捷键"
            placeholder="搜索命令或键位"
            allowClear
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            className="uw-settings-search"
          />
          <div className="uw-settings-toolbar-actions">
            <span className="uw-settings-muted">已自定义 {customizedCount} 项</span>
            <Button
              loading={resetAll.isPending}
              disabled={customizedCount === 0 || locked}
              onClick={resetAllWithConfirm}
            >
              全部恢复默认
            </Button>
          </div>
        </div>
        <SettingsCard>
          {commands.length === 0 ? (
            <div className="uw-settings-empty-state">
              <div className="uw-settings-empty-text">没有匹配的快捷键命令。</div>
            </div>
          ) : (
            <table className="uw-shortcuts-table" aria-label="快捷键命令列表">
              <thead>
                <tr>
                  <th>命令</th>
                  <th>按键绑定</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {commands.map((command) => (
                  <tr key={command.id} data-testid={`shortcut-${command.id}`}>
                    <td>
                      <div className="uw-shortcuts-command">
                        <span className="uw-shortcuts-command-label">{command.label}</span>
                        {command.customized && (
                          <span className="uw-shortcuts-command-meta">
                            <span>默认 {shortcutDisplayText(command.defaultKeys)}</span>
                            <span>已自定义</span>
                          </span>
                        )}
                      </div>
                    </td>
                    <td><Keycaps keys={command.keys} /></td>
                    <td>
                      <div className="uw-shortcuts-actions">
                        <SettingsIconButton
                          label={`设置${command.label}的快捷键`}
                          icon={<EditOutlined aria-hidden />}
                          disabled={locked}
                          onClick={() => openEdit(command)}
                        />
                        <SettingsIconButton
                          label="清除"
                          icon={<CloseCircleOutlined aria-hidden />}
                          disabled={command.keys === null || locked}
                          onClick={() => clearCommand(command)}
                        />
                        <SettingsIconButton
                          label="恢复默认"
                          icon={<ReloadOutlined aria-hidden />}
                          disabled={!command.customized || locked}
                          onClick={() => resetCommand(command)}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </SettingsCard>
      </SettingsSection>
      <Modal
        open={editing !== null}
        title={editing === null ? "设置快捷键" : `设置「${editing.label}」快捷键`}
        okText="保存"
        cancelText="取消"
        confirmLoading={setShortcuts.isPending}
        okButtonProps={{ disabled: draftKeys === null || locked }}
        onOk={() => void saveEdit()}
        onCancel={closeEdit}
        destroyOnHidden
      >
        <div
          ref={captureRef}
          className="uw-shortcuts-edit-capture"
          tabIndex={0}
          onKeyDown={onCaptureKeyDown}
          onClick={() => captureRef.current?.focus()}
        >
          <p className="uw-shortcuts-edit-hint">
            按下新的组合键；Esc 取消，Backspace/Delete 清除录入。
          </p>
          <div className="uw-shortcuts-edit-keys">
            <span className="uw-settings-muted">当前</span>
            <Keycaps keys={editing?.keys ?? null} />
          </div>
          <div className="uw-shortcuts-edit-keys">
            <span className="uw-settings-muted">新键位</span>
            {draftKeys === null
              ? <span className="uw-settings-muted">等待按键…</span>
              : <Keycaps keys={draftKeys} />}
          </div>
          {recordError !== null && (
            <div className="uw-settings-inline-error" role="alert">{recordError}</div>
          )}
          {modalError !== null && (
            <div className="uw-settings-inline-error" role="alert">{modalError}</div>
          )}
        </div>
      </Modal>
    </SettingsSections>
  );
}
