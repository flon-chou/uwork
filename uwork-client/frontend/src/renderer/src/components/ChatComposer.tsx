import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Sender } from "@ant-design/x";
import type { SlotConfigType } from "@ant-design/x/es/sender/interface";
import { Button, Popover, Tabs, Typography } from "antd";
import { DataList } from "./ui/DataList";
import { ArrowUpOutlined, PaperClipOutlined, StopOutlined } from "@ant-design/icons";
import { ModelPicker, type ModelPolicySpace } from "./ModelPicker";
import { PermissionModePicker } from "./PermissionModePicker";
import { WorkspacePicker, type PickerSpace } from "./WorkspacePicker";
import { CapabilityChip } from "./CapabilityChip";
import { CapabilityDefaultIcon, capabilityDisplayType } from "./CapabilityDefaultIcon";
import { ComposerAttachments } from "../pages/chat/AttachmentList";
import type { AttachmentView } from "../api";
import type { ModelRow } from "../api";
import type { PermissionMode } from "../pages/chat/UWorkChatProvider";
import { contentText, type CapabilityKind, type CapabilityReference, type ContentPart, type SlashCommand } from "../../../shared/chat-capabilities";
import { isMacPlatform } from "../../../shared/basic-settings";
import { onShortcut, registerCommandAvailability } from "../shortcuts";
import "./chat-composer.css";

export type ComposerSpace = ModelPolicySpace;

const KINDS: CapabilityKind[] = ["skill", "plugin", "connector"];
const KIND_LABEL: Record<CapabilityKind, string> = { skill: "技能", plugin: "插件", connector: "连接器" };
type PanelKind = CapabilityKind | "command";

export interface ChatComposerProps {
  /** 发送方式（US-CLI-202；§11.18.3）：enter＝Enter 发送；modifier_enter＝Mod+Enter 发送 */
  sendMode?: "enter" | "modifier_enter";
  /** 有序正文/引用（唯一真源在 Chat；词槽非受控，仅 resetKey 变化时重建）。 */
  parts: ContentPart[];
  onPartsChange: (parts: ContentPart[]) => void;
  resetKey: number;
  references: CapabilityReference[];
  /** 插件命令目录（/插件名:命令）；缺省空＝不显示命令类。 */
  commands?: SlashCommand[];
  /** 历史/编辑载入的展示快照：仅供标签命名，不进 / 候选（A-3）。 */
  snapshots?: CapabilityReference[];
  referencesState: "loading" | "error" | "ready";
  onReferencesRetry: () => void;
  onSubmit: (text: string) => void;
  onInterrupt: () => void;
  models: ModelRow[];
  modelId: string | null;
  onModelChange: (modelId: string) => void;
  hiddenModelIds?: ReadonlySet<string>;
  spaces: PickerSpace[];
  spaceId: string | null;
  onSpaceChange: (spaceId: string | null) => void;
  onSpacesChanged: () => void;
  spacesLoading?: boolean;
  spacesLoadError?: boolean;
  onSpacesRetry?: () => void;
  spaceLocked: boolean;
  running: boolean;
  awaitingConfirmation: boolean;
  waitingAdmission?: boolean;
  editingHint?: string | null;
  onCancelEdit?: () => void;
  attachments?: AttachmentView[];
  onAttachmentPick?: () => void;
  onAttachmentRemove?: (attachmentId: string) => void;
  permissionMode: PermissionMode | null;
  onPermissionModeChange: (mode: PermissionMode) => void;
  modelSwitching?: boolean;
  catalogUnavailable?: boolean;
  loading?: boolean;
  policySpace?: ComposerSpace;
  onManageModels?: () => void;
}

function toSlots(parts: ContentPart[], refs: Map<string, CapabilityReference>): SlotConfigType[] {
  return parts.map((part, index) => part.type === "text"
    ? { type: "text" as const, value: part.text, editable: true, key: `t${index}` }
    : {
        type: "tag" as const,
        key: `cap:${part.capability_id}`,
        props: {
          value: part.kind,
          label: <CapabilityChip kind={part.kind} iconKey={refs.get(part.capability_id)?.icon_key} name={refs.get(part.capability_id)?.display_name ?? part.capability_id} />,
        },
      });
}

/** D5 触发边界：光标前文本以起点/空白后的半角 /query 结尾才触发；路径/URL 中间斜杠不触发。 */
export function matchTrigger(before: string): { query: string; replace: string } | null {
  const match = /(?:^|\s)(\/[^\s/]*)$/.exec(before);
  return match ? { query: match[1].slice(1), replace: match[1] } : null;
}

type Trigger = { query: string; replace: string };

function triggerKeyOf(match: Trigger | null): string | null {
  return match === null ? null : `${match.replace}\u0000${match.query}`;
}

function fromSlots(slots: SlotConfigType[]): ContentPart[] {
  const parts: ContentPart[] = [];
  for (const slot of slots) {
    if (slot.type === "text") parts.push({ type: "text", text: slot.value ?? "" });
    else if (slot.type === "tag" && slot.key.startsWith("cap:")) {
      const kind = slot.props?.value;
      parts.push({
        type: "capability",
        capability_id: slot.key.slice(4),
        kind: kind === "plugin" ? "plugin" : kind === "connector" ? "connector" : "skill",
      });
    }
  }
  return parts;
}

export function ChatComposer(props: ChatComposerProps) {
  const { parts, onPartsChange, resetKey, references, commands = [], snapshots = [], referencesState, onReferencesRetry,
    onSubmit, onInterrupt, models, modelId, onModelChange,
    spaces, spaceId, onSpaceChange, onSpacesChanged, spacesLoading = false,
    spacesLoadError = false, onSpacesRetry, spaceLocked, running, awaitingConfirmation,
    waitingAdmission = false, editingHint = null, onCancelEdit,
    attachments = [], onAttachmentPick, onAttachmentRemove,
    permissionMode, onPermissionModeChange,
    modelSwitching = false, catalogUnavailable = false, loading = false,
    policySpace, onManageModels, sendMode = "enter", hiddenModelIds } = props;
  const composing = useRef(false);
  const savedRange = useRef<Range | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const senderRef = useRef<React.ComponentRef<typeof Sender>>(null);
  useEffect(() => {
    const releaseAvailability = registerCommandAvailability("composer.focus", () => true);
    const offCommand = onShortcut((commandId) => {
      if (commandId !== "composer.focus") return;
      const input = senderRef.current?.inputElement as HTMLElement | undefined;
      input?.focus();
    });
    return () => {
      releaseAvailability();
      offCommand();
    };
  }, []);
  const refsById = useMemo(() => new Map([...snapshots, ...references].map((ref) => [ref.capability_id, ref])), [references, snapshots]);
  const [slots, setSlots] = useState<SlotConfigType[]>(() => toSlots(parts, refsById));
  const [layer, setLayer] = useState<Trigger | null>(null);
  const [kind, setKind] = useState<PanelKind>(() => (commands.length > 0 ? "command" : "skill"));
  const [active, setActive] = useState(0);
  const dismissedTrigger = useRef<string | null>(null);
  const layerRootRef = useRef<HTMLDivElement | null>(null);
  // 词槽只在外部重置（草稿恢复/编辑载入/受理清空）时重建，避免每次 onChange 回灌重建光标。
  useEffect(() => {
    setSlots(toSlots(parts, refsById));
    setLayer(null);
    dismissedTrigger.current = null;
  }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = running || awaitingConfirmation || waitingAdmission;
  const text = contentText(parts);
  const canSend = text.trim() !== "" && !busy && !loading && !catalogUnavailable && modelId !== null && models.some((model) => model.model_id === modelId && model.is_available);
  const availableKinds = useMemo<PanelKind[]>(
    () => (commands.length > 0 ? ["command", ...KINDS] : KINDS),
    [commands.length],
  );
  useEffect(() => {
    if (kind === "command" && commands.length === 0) setKind("skill");
  }, [kind, commands.length]);
  const commandCandidates = useMemo(() => {
    const query = (layer?.query ?? "").toLowerCase();
    return commands.filter((cmd) => query === ""
      || cmd.key.toLowerCase().includes(query) || cmd.name.toLowerCase().includes(query)
      || cmd.plugin.toLowerCase().includes(query) || cmd.description.toLowerCase().includes(query));
  }, [commands, layer]);
  const candidates = useMemo(() => {
    const query = (layer?.query ?? "").toLowerCase();
    return kind === "command" ? [] : references.filter((ref) => ref.kind === kind
      && (query === "" || ref.display_name.toLowerCase().includes(query) || ref.summary.toLowerCase().includes(query)));
  }, [references, kind, layer]);
  const activeCount = kind === "command" ? commandCandidates.length : candidates.length;
  const activeIndex = activeCount === 0 ? -1 : Math.min(active, activeCount - 1);
  const current = kind === "command"
    ? (activeIndex >= 0 ? commandCandidates[activeIndex] : undefined)
    : (activeIndex >= 0 ? candidates[activeIndex] : undefined);
  const currentCommand = kind === "command" ? current as SlashCommand | undefined : undefined;
  const currentRef = kind !== "command" ? current as CapabilityReference | undefined : undefined;
  const indexByCapability = useMemo(
    () => new Map(candidates.map((ref, index) => [ref.capability_id, index])),
    [candidates],
  );

  // 候选高亮只在类别或查询词变化时回到首项；按键抬起/光标移动不得覆盖上下键选择。
  useEffect(() => { setActive(0); }, [kind, layer?.query, commands.length]);
  useEffect(() => {
    if (layer === null || activeIndex < 0) return;
    const node = layerRootRef.current?.querySelector<HTMLElement>(".uw-cap-layer-item.is-active");
    if (typeof node?.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" });
  }, [kind, layer, activeIndex]);

  // D5：触发判定基于光标前文本（起点/空白后/标签后），不再仅末槽尾片段。
  const updateLayer = (): void => {
    if (composing.current) return;
    const el = senderRef.current?.inputElement as HTMLElement | undefined;
    const sel = window.getSelection();
    if (el === undefined || sel === null || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.endContainer)) return;
    const pre = range.cloneRange();
    pre.selectNodeContents(el);
    pre.setEnd(range.endContainer, range.endOffset);
    const match = matchTrigger(pre.toString());
    savedRange.current = match ? range.cloneRange() : null;
    const key = triggerKeyOf(match);
    if (key !== null && dismissedTrigger.current === key) return;
    dismissedTrigger.current = null;
    setLayer((prev) => {
      if (prev === null || match === null) return prev === match ? prev : match;
      return prev.query === match.query && prev.replace === match.replace ? prev : match;
    });
  };
  const insertRef = (ref: CapabilityReference): boolean => {
    if (!ref.selectable || layer === null) return false;
    if (parts.some((part) => part.type === "capability" && part.capability_id === ref.capability_id)) {
      setLayer(null);
      dismissedTrigger.current = null;
      return true;
    }
    const sel = window.getSelection();
    if (savedRange.current !== null && sel !== null) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    }
    senderRef.current?.insert([{
      type: "tag", key: `cap:${ref.capability_id}`,
      props: { value: ref.kind, label: <CapabilityChip kind={ref.kind} iconKey={ref.icon_key} name={ref.display_name} /> },
    }], "cursor", layer.replace);
    setLayer(null);
    dismissedTrigger.current = null;
    return true;
  };
  const insertCommand = (command: SlashCommand): boolean => {
    if (layer === null) return false;
    const sel = window.getSelection();
    if (savedRange.current !== null && sel !== null) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    }
    senderRef.current?.insert([{ type: "text", value: `/${command.key} ` }], "cursor", layer.replace);
    setLayer(null);
    dismissedTrigger.current = null;
    return true;
  };
  const insertCurrent = (): boolean => {
    if (kind === "command") return currentCommand !== undefined && insertCommand(currentCommand);
    return currentRef !== undefined && insertRef(currentRef);
  };

  const handleKeyDown = (event: KeyboardEvent<Element>) => {
    if (composing.current || event.nativeEvent.isComposing) return false;
    if (layer !== null) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (activeCount > 0) {
          const delta = event.key === "ArrowDown" ? 1 : -1;
          setActive((index) => {
            const clamped = Math.min(index, activeCount - 1);
            return (clamped + delta + activeCount) % activeCount;
          });
        }
        return false;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        setKind((value) => availableKinds[
          (availableKinds.indexOf(value) + (event.key === "ArrowRight" ? 1 : availableKinds.length - 1))
          % availableKinds.length
        ] ?? "skill");
        setActive(0);
        return false;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        if (insertCurrent()) { event.preventDefault(); return false; }
        if (event.key === "Enter") { event.preventDefault(); return false; }
        setLayer(null); // 无可选项：Tab 关层后按正常焦点序离开
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        dismissedTrigger.current = triggerKeyOf(layer);
        setLayer(null);
        return false;
      }
    }
    if (event.key !== "Enter") return;
    // 发送方式（§11.18.3）：缺省 Enter 发送；modifier_enter 时只有 Mod+Enter 发送。
    // 组字与能力候选优先于本分支（上面已先行处理）。
    if (sendMode === "modifier_enter") {
      const modPressed = isMacPlatform() ? event.metaKey : event.ctrlKey;
      if (!modPressed) return;
      if (event.altKey) return;
    } else if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) {
      return;
    }
    event.preventDefault();
    if (canSend) onSubmit(text);
    return false;
  };

  const layerNode = (
    <div className="uw-cap-layer" role="dialog" aria-label="选择能力引用" ref={layerRootRef}>
      <Tabs
        size="small"
        tabBarGutter={16}
        activeKey={kind}
        onChange={(key) => { setKind(key as PanelKind); setActive(0); }}
        styles={{
          header: { marginBottom: "var(--uw-space-1)" },
          item: { padding: "4px 0", fontSize: "var(--uw-text-sm)", lineHeight: 1.4 },
        }}
        items={availableKinds.map((value) => ({
          key: value, label: value === "command" ? "命令" : KIND_LABEL[value],
        }))}
      />
      {referencesState === "loading" && (
        <Typography.Text type="secondary" className="uw-cap-layer-state">能力目录加载中…</Typography.Text>
      )}
      {referencesState === "error" && (
        <div className="uw-cap-layer-error" role="alert">
          <Typography.Text type="danger">能力目录读取失败</Typography.Text>
          <Button size="small" type="link" onClick={onReferencesRetry}>重试</Button>
        </div>
      )}
      {referencesState === "ready" && kind === "command" && (
        <DataList
          items={commandCandidates}
          rowKey="key"
          empty="当前分类无匹配命令"
          className="uw-cap-layer-list"
          itemClassName="uw-cap-layer-row"
          render={(command) => {
            const index = commandCandidates.findIndex((item) => item.key === command.key);
            const isActive = currentCommand?.key === command.key;
            return (
              <div
                className={`uw-cap-layer-item${isActive ? " is-active" : ""}`}
                role="option"
                aria-selected={isActive}
                onMouseEnter={() => setActive(index)}
                onClick={() => { setActive(index); insertCommand(command); }}
              >
                <span className="uw-cap-layer-name">/{command.key}</span>
                <span className="uw-cap-layer-summary">
                  {command.description}{command.argument_hint !== "" ? ` · ${command.argument_hint}` : ""}
                </span>
                <span className="uw-cap-layer-origin">{command.plugin}</span>
              </div>
            );
          }}
        />
      )}
      {referencesState === "ready" && kind !== "command" && (
        <DataList
          items={candidates}
          rowKey="capability_id"
          empty="当前分类无匹配能力"
          className="uw-cap-layer-list"
          itemClassName="uw-cap-layer-row"
          render={(ref) => {
            const index = indexByCapability.get(ref.capability_id) ?? 0;
            const isActive = currentRef?.capability_id === ref.capability_id;
            return (
              <div
                className={`uw-cap-layer-item${isActive ? " is-active" : ""}${ref.selectable ? "" : " is-disabled"}`}
                role="option"
                aria-selected={isActive}
                aria-disabled={!ref.selectable}
                onMouseEnter={() => setActive(index)}
                onClick={() => { setActive(index); insertRef(ref); }}
              >
                <CapabilityDefaultIcon type={capabilityDisplayType(ref.kind)} size={16} />
                <span className="uw-cap-layer-name">{ref.display_name}</span>
                <span className="uw-cap-layer-summary">
                  {ref.selectable ? ref.summary : (ref.unavailable_reason ?? "不可用")}
                </span>
                <span className="uw-cap-layer-origin" title={`${ref.display_name}（${ref.capability_id}）`}>
                  {ref.publisher || ref.origin}
                  {candidates.filter((item) => item.display_name === ref.display_name).length > 1
                    ? ` · ${ref.capability_id.slice(-4)}` : ""}
                </span>
                {parts.some((part) => part.type === "capability" && part.capability_id === ref.capability_id)
                  && <span className="uw-cap-layer-added">已添加</span>}
              </div>
            );
          }}
        />
      )}
      <div className="uw-cap-layer-keys" aria-hidden="true">
        <span>↑↓ 选择</span><span>←→ 切换类别</span><span>Enter / Tab 添加</span><span>Esc 关闭</span>
      </div>
    </div>
  );

  return (
    <div className="uw-chat-composer" data-chat-composer data-chat-dropzone>
      <div className="uw-composer-shell" ref={shellRef} data-cap-layer={layer === null ? "closed" : "open"}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; updateLayer(); }}>
        {editingHint !== null && (
          <div className="uw-composer-edit-hint" role="status">
            <Typography.Text type="warning">{editingHint}</Typography.Text>
            {onCancelEdit !== undefined && (
              <Button size="small" type="text" onClick={onCancelEdit}>取消编辑</Button>
            )}
          </div>
        )}
        {(catalogUnavailable || models.length === 0) && !loading && (
          <Typography.Text type="secondary" className="uw-composer-inline-notice">
            {catalogUnavailable ? "模型目录暂不可达，请检查网络后重试。" : "暂无可用模型，暂时无法发送。"}
          </Typography.Text>
        )}
        <Popover
          open={layer !== null}
          onOpenChange={(open) => { if (!open) setLayer(null); }}
          placement="topLeft"
          align={{ offset: [0, -16] }}
          trigger={[]}
          arrow={false}
          overlayClassName="uw-cap-popover"
          styles={{ root: { left: -1, maxWidth: "calc(100% + 2px)" } }}
          getPopupContainer={() => shellRef.current ?? document.body}
          content={layerNode}
        >
          <Sender
            ref={senderRef}
            slotConfig={slots}
            onChange={(_value, _event, slotConfig) => {
              const cfg = slotConfig ?? senderRef.current?.getValue().slotConfig ?? [];
              onPartsChange(fromSlots(cfg));
              updateLayer();
            }}
            onKeyUp={() => { updateLayer(); }}
            onPaste={() => { setLayer(null); }}
            onSubmit={(message) => { if (canSend && !composing.current && layer === null) onSubmit(message); }}
            onKeyDown={handleKeyDown}
            loading={running}
            submitType="enter"
            suffix={false}
            autoSize={{ minRows: 3, maxRows: 6 }}
            placeholder={commands.length > 0 ? "输入问题或任务，/ 引用能力或命令" : "输入问题或任务，/ 引用能力"}
            aria-label="输入问题或任务"
            header={attachments.length > 0
              ? (
                <ComposerAttachments
                  attachments={attachments}
                  disabled={busy}
                  onRemove={onAttachmentRemove ?? (() => {})}
                />
              )
              : undefined}
          />
        </Popover>
        <div className="uw-composer-toolbar">
          <div className="uw-composer-tools-left">
            {onAttachmentPick !== undefined && (
              <Button size="small" type="text" className="uw-attachment-add" aria-label="添加附件"
                icon={<PaperClipOutlined />} disabled={busy} onClick={onAttachmentPick} />
            )}
            <PermissionModePicker
              value={permissionMode}
              onChange={onPermissionModeChange}
              disabled={busy}
            />
          </div>
          <div className="uw-composer-actions">
            <ModelPicker models={models} value={modelId} onChange={onModelChange}
              hiddenModelIds={hiddenModelIds}
              disabled={busy || modelSwitching} loading={loading}
              catalogUnavailable={catalogUnavailable} space={policySpace} onManage={onManageModels} />
            {busy ? (
              <Button className="uw-composer-send is-round" icon={<StopOutlined />} aria-label="打断当前轮" onClick={onInterrupt} />
            ) : (
              <Button type="primary" className="uw-composer-send is-round" icon={<ArrowUpOutlined />}
                aria-label="发送" disabled={!canSend} onClick={() => onSubmit(text)} />
            )}
          </div>
        </div>
      </div>
      <div className="uw-composer-below">
        <WorkspacePicker
          spaces={spaces}
          value={spaceId}
          onChange={onSpaceChange}
          onRenamed={onSpacesChanged}
          onCreated={onSpacesChanged}
          disabled={spaceLocked}
          loading={spacesLoading}
          loadError={spacesLoadError}
          onRetry={onSpacesRetry}
        />
      </div>
    </div>
  );
}
