import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import {
  CheckOutlined,
  EllipsisOutlined,
  FolderOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { App, Button, Input, Popover } from "antd";
import { detailOf } from "../api";
import { CreateWorkspaceModal } from "./CreateWorkspaceModal";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { IconChevronDown } from "./ui/ChevronIcon";
import "./workspace.css";

export interface PickerSpace {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
  updated_at: string;
  folderPath: string | null;
  folderAvailable: boolean | null;
  /** 不可选原因（如已归档绑定）；缺省按文件夹可用性给文案。 */
  disabledReason?: string;
}

export interface WorkspacePickerProps {
  spaces: PickerSpace[];
  value: string | null;
  onChange: (spaceId: string | null) => void;
  onRenamed: () => void;
  onCreated: () => void;
  disabled?: boolean;
  loading?: boolean;
  loadError?: boolean;
  onRetry?: () => void;
  /** 是否显示「不指定工作空间」项；任务等必须绑定具体空间的场景传 false。 */
  allowNone?: boolean;
}

const NONE_OPTION = "__none__";

export function WorkspacePicker({
  spaces,
  value,
  onChange,
  onRenamed,
  onCreated,
  disabled = false,
  loading = false,
  loadError = false,
  onRetry,
  allowNone = true,
}: WorkspacePickerProps) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [menuSpaceId, setMenuSpaceId] = useState<string | null>(null);
  const [renamingSpaceId, setRenamingSpaceId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [focusedOption, setFocusedOption] = useState<string>(value === null ? NONE_OPTION : value);

  const selected = spaces.find((space) => space.id === value);
  const ordered = useMemo(
    () => [...spaces].sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    [spaces],
  );
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (keyword === "") return ordered;
    return ordered.filter((space) =>
      space.name.toLowerCase().includes(keyword)
      || (space.folderPath?.toLowerCase().includes(keyword) ?? false));
  }, [ordered, query]);
  const optionKeys = [
    ...(allowNone ? [NONE_OPTION] : []),
    ...filtered.map((space) => space.id),
  ];
  const selectedOptionKey = value === null
    ? (allowNone ? NONE_OPTION : optionKeys[0] ?? "")
    : value;
  const tabbableOption = optionKeys.includes(focusedOption)
    ? focusedOption
    : optionKeys.includes(selectedOptionKey) ? selectedOptionKey : optionKeys[0] ?? "";
  useEffect(() => {
    if (!open) return;
    setFocusedOption(selectedOptionKey);
  }, [open, selectedOptionKey]);

  const closePopover = () => {
    setOpen(false);
    setMenuSpaceId(null);
    setRenamingSpaceId(null);
  };

  const choose = (space: PickerSpace) => {
    if (space.folderAvailable !== true) return;
    onChange(space.id);
    closePopover();
  };

  const onOptionKeyDown = (event: KeyboardEvent<HTMLDivElement>, space: PickerSpace) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(space);
    }
  };

  const onListboxKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp"
      && event.key !== "Home" && event.key !== "End") return;
    const options = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'),
    );
    if (options.length === 0) return;
    event.preventDefault();
    const currentIndex = options.findIndex((node) => node === document.activeElement);
    let nextIndex = currentIndex;
    if (currentIndex === -1) {
      const fallback = options.findIndex((node) => node.dataset.optionKey === tabbableOption);
      nextIndex = event.key === "ArrowUp" || event.key === "End"
        ? options.length - 1
        : fallback >= 0 ? fallback : 0;
    } else if (event.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % options.length;
    } else if (event.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + options.length) % options.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else {
      nextIndex = options.length - 1;
    }
    const next = options[nextIndex] as HTMLElement;
    const key = next.dataset.optionKey;
    if (key !== undefined) setFocusedOption(key);
    next.focus();
  };

  const startRename = (space: PickerSpace) => {
    setMenuSpaceId(null);
    setRenamingSpaceId(space.id);
    setRenameValue(space.name);
  };

  const cancelRename = () => setRenamingSpaceId(null);

  const submitRename = async (space: PickerSpace) => {
    const name = renameValue.trim();
    if (name === "") return;
    try {
      const outcome = await window.uwork.workspace.update(space.id, { name });
      if (outcome.status !== 200) {
        message.error(detailOf(outcome));
        return;
      }
      setRenamingSpaceId(null);
      onRenamed();
    } catch {
      message.error("工作空间重命名失败，请重试");
    }
  };

  const content = (
    <div className="uw-ws-picker" role="dialog" aria-label="选择工作空间" aria-hidden={!open}>
      <Input
        aria-label="搜索工作空间"
        placeholder="搜索名称或路径"
        prefix={<SearchOutlined />}
        allowClear
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {loading ? (
        <div className="uw-ws-picker-state">工作空间加载中…</div>
      ) : loadError ? (
        <div className="uw-ws-picker-state">
          <span>工作空间加载失败</span>
          <Button size="small" onClick={onRetry}>重试</Button>
        </div>
      ) : (
        <>
          <div className="uw-ws-picker-list" role="listbox" onKeyDown={onListboxKeyDown}>
            {allowNone && (
              <div
                className="uw-ws-picker-option"
                role="option"
                aria-selected={value === null}
                tabIndex={tabbableOption === NONE_OPTION ? 0 : -1}
                data-option-key={NONE_OPTION}
                onFocus={() => setFocusedOption(NONE_OPTION)}
                onClick={() => { onChange(null); closePopover(); }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onChange(null);
                    closePopover();
                  }
                }}
              >
                <FolderOutlined />
                <span className="uw-ws-picker-name">不指定工作空间</span>
                {value === null && <CheckOutlined className="uw-ws-picker-check" />}
              </div>
            )}
            {filtered.map((space) => {
              const unavailable = space.folderAvailable !== true;
              const title = space.disabledReason ?? (space.folderAvailable === false
                ? "文件夹不可用"
                : space.folderAvailable === null ? "文件夹状态暂不可用" : undefined);
              return (
                <div
                  key={space.id}
                  className={`uw-ws-picker-option${unavailable ? " is-disabled" : ""}`}
                  role="option"
                  aria-selected={value === space.id}
                  aria-disabled={unavailable}
                  tabIndex={tabbableOption === space.id ? 0 : -1}
                  data-option-key={space.id}
                  title={title}
                  onFocus={() => setFocusedOption(space.id)}
                  onClick={() => choose(space)}
                  onKeyDown={(event) => onOptionKeyDown(event, space)}
                >
                  <WorkspaceIcon icon={space.icon} color={space.color} />
                  {renamingSpaceId === space.id ? (
                    <Input
                      aria-label="重命名工作空间"
                      size="small"
                      value={renameValue}
                      onChange={(event) => setRenameValue(event.target.value)}
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Enter") void submitRename(space);
                        if (event.key === "Escape") cancelRename();
                      }}
                      onBlur={cancelRename}
                    />
                  ) : (
                    <span className="uw-ws-picker-name">
                      <span>{space.name}</span>
                      {space.folderPath && <small>{space.folderPath}</small>}
                    </span>
                  )}
                  {value === space.id && <CheckOutlined className="uw-ws-picker-check" />}
                  <button
                    type="button"
                    className="uw-ws-row-menu"
                    aria-label={`工作空间操作 ${space.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      setMenuSpaceId(menuSpaceId === space.id ? null : space.id);
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    <EllipsisOutlined />
                  </button>
                  {menuSpaceId === space.id && (
                    <div className="uw-ws-row-menu-pop">
                      <button type="button" onClick={(event) => {
                        event.stopPropagation();
                        startRename(space);
                      }} onKeyDown={(event) => event.stopPropagation()}>重命名</button>
                    </div>
                  )}
                </div>
              );
            })}
            {filtered.length === 0 && (
              <div className="uw-ws-picker-state">没有匹配的工作空间</div>
            )}
          </div>
          <button type="button" className="uw-ws-picker-create"
            onClick={() => { closePopover(); setCreateOpen(true); }}>
            ＋ 新建工作空间
          </button>
        </>
      )}
    </div>
  );

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setMenuSpaceId(null);
            setRenamingSpaceId(null);
          }
        }}
        trigger="click"
        placement="topLeft"
        destroyOnHidden
        content={content}
        rootClassName="uw-ws-popover"
      >
        <button
          type="button"
          className="uw-ws-chip"
          aria-label="工作空间"
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          title={disabled ? "会话建立后不可更改" : undefined}
        >
          {selected ? (
            <><WorkspaceIcon icon={selected.icon} color={selected.color} /><span>{selected.name}</span></>
          ) : (
            <><FolderOutlined /><span>{loading ? "工作空间加载中…" : loadError ? "工作空间加载失败" : "选择工作空间"}</span></>
          )}
          <IconChevronDown />
        </button>
      </Popover>
      <CreateWorkspaceModal
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onCreated={(spaceId) => {
          setCreateOpen(false);
          onCreated();
          onChange(spaceId);
        }}
      />
    </>
  );
}
