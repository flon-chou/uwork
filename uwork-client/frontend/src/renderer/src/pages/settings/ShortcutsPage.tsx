import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Input, Radio, Space, Typography } from "antd";
import {
  useResetShortcut,
  useResetShortcuts,
  useSetShortcuts,
  useShortcuts,
} from "../../queries/basicSettings";
import type { ShortcutCommandView } from "../../api";

/** 键事件 → 规范键串（Mod 表示平台主修饰键）。 */
function comboFromEvent(event: React.KeyboardEvent): string | null {
  const key = event.key;
  if (key === "Control" || key === "Shift" || key === "Alt" || key === "Meta") return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Meta");
  const named = key.length === 1 ? key.toUpperCase() : key;
  parts.push(named);
  return parts.join("+");
}

/** 键串展示：把 Ctrl/Meta 显示为 Mod（平台主修饰键）。 */
function displayKeys(keys: string | null): string {
  if (keys === null) return "未设置";
  const isMac = typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac");
  return keys
    .split("+")
    .map((part) => {
      if (part === "Meta") return "Mod";
      if (part === "Ctrl") return isMac ? "Control" : "Ctrl";
      return part;
    })
    .join("+");
}

/**
 * 快捷键页（US-CLI-202；§11.18.3）。
 *
 * 列表展示**完整最终生效表**（默认＋override）；改键、清除、单项恢复与全部恢复
 * 都经主进程保存，冲突与保留键由主进程判定后回抛，保存失败时旧键位继续生效。
 */
export function ShortcutsPage() {
  const { data, isPending, error } = useShortcuts();
  const setShortcuts = useSetShortcuts();
  const resetOne = useResetShortcut();
  const resetAll = useResetShortcuts();
  const [keyword, setKeyword] = useState("");
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [pendingKeys, setPendingKeys] = useState<Record<string, string | null>>({});
  const [sendMode, setSendMode] = useState<"enter" | "modifier_enter">("enter");

  useEffect(() => {
    if (data !== undefined) setSendMode(data.send_mode);
  }, [data]);

  const commands = useMemo(() => {
    const list = data?.commands ?? [];
    const trimmed = keyword.trim();
    if (trimmed === "") return list;
    return list.filter((command) =>
      command.label.includes(trimmed)
      || command.id.includes(trimmed)
      || (command.keys ?? "").toLowerCase().includes(trimmed.toLowerCase()),
    );
  }, [data, keyword]);

  if (isPending) {
    return <Card><Typography.Text role="status">正在读取快捷键…</Typography.Text></Card>;
  }
  if (error !== null || data === undefined) {
    return (
      <Card>
        <Alert type="error" title="快捷键读取失败" description="请稍后重试。" showIcon />
      </Card>
    );
  }

  const effective = (command: ShortcutCommandView): string | null =>
    (Object.prototype.hasOwnProperty.call(pendingKeys, command.id)
      ? pendingKeys[command.id]
      : command.keys);

  const save = () => {
    const overrides: Record<string, string | null> = {};
    for (const command of data.commands) {
      const value = effective(command);
      if (value !== command.keys) overrides[command.id] = value;
    }
    setShortcuts.mutate({ overrides, send_mode: sendMode });
  };

  return (
    <Card data-testid="shortcuts-settings">
      <Space orientation="vertical" size="large" className="uw-basic-stack">
        <div>
          <Typography.Title level={5}>发送方式</Typography.Title>
          <Radio.Group
            aria-label="发送方式"
            value={sendMode}
            onChange={(event) => setSendMode(event.target.value)}
          >
            <Radio value="enter">Enter 发送</Radio>
            <Radio value="modifier_enter">Mod+Enter 发送</Radio>
          </Radio.Group>
          <Typography.Paragraph type="secondary">
            仅影响发送框；输入法组字与候选窗口仍按系统行为处理。
          </Typography.Paragraph>
        </div>

        <div>
          <Space wrap className="uw-basic-toolbar">
            <Input
              aria-label="搜索快捷键"
              placeholder="搜索命令或键位"
              allowClear
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              className="uw-basic-search"
            />
            <Space>
              <Button
                loading={resetAll.isPending}
                onClick={() => { setPendingKeys({}); resetAll.mutate(); }}
              >
                全部恢复默认
              </Button>
              <Button type="primary" loading={setShortcuts.isPending} onClick={() => save()}>
                保存
              </Button>
            </Space>
          </Space>
        </div>

        {setShortcuts.isError && (
          <Alert
            type="error"
            title="快捷键保存失败"
            description={setShortcuts.error instanceof Error ? setShortcuts.error.message : "设置未生效，旧键位继续有效。"}
            showIcon
          />
        )}
        {(data.conflicts ?? []).length > 0 && (
          <Alert
            type="warning"
            title="存在键位冲突"
            description={(data.conflicts ?? []).map((conflict) => conflict.keys).join("；")}
            showIcon
          />
        )}

        <div role="list" aria-label="快捷键命令列表">
          {commands.length === 0 && (
            <Typography.Text type="secondary">没有匹配的快捷键命令。</Typography.Text>
          )}
          {commands.map((command) => {
            const value = effective(command);
            const recording = recordingId === command.id;
            return (
              <div
                key={command.id}
                role="listitem"
                data-testid={`shortcut-${command.id}`}
                className="uw-shortcut-row"
              >
                <Typography.Text className="uw-shortcut-label">{command.label}</Typography.Text>
                <Button
                  aria-label={`设置${command.label}的快捷键`}
                  onClick={() => { setRecordingId(recording ? null : command.id); setPendingKeys({ ...pendingKeys, [command.id]: value }); }}
                  onKeyDown={(event) => {
                    if (!recording) return;
                    if (event.key === "Escape") { setRecordingId(null); return; }
                    event.preventDefault();
                    event.stopPropagation();
                    const combo = comboFromEvent(event);
                    if (combo === null) return;
                    setPendingKeys({ ...pendingKeys, [command.id]: combo });
                    setRecordingId(null);
                  }}
                >
                  {recording ? "按下组合键（Esc 取消）" : displayKeys(value)}
                </Button>
                <Button
                  size="small"
                  disabled={value === null}
                  onClick={() => setPendingKeys({ ...pendingKeys, [command.id]: null })}
                >
                  清除
                </Button>
                <Button
                  size="small"
                  disabled={!command.customized && value === command.defaultKeys}
                  loading={resetOne.isPending}
                  onClick={() => {
                    setPendingKeys({ ...pendingKeys, [command.id]: command.defaultKeys });
                    resetOne.mutate(command.id);
                  }}
                >
                  恢复默认
                </Button>
                <Typography.Text type="secondary">默认 {displayKeys(command.defaultKeys)}</Typography.Text>
              </div>
            );
          })}
        </div>
      </Space>
    </Card>
  );
}
