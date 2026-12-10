import { useRef, useState, type ReactNode } from "react";
import {
  CheckOutlined,
  QuestionCircleOutlined,
  SafetyCertificateOutlined,
  UnlockOutlined,
} from "@ant-design/icons";
import { Button, Modal, Popover } from "antd";
import type { PermissionMode } from "../pages/chat/UWorkChatProvider";
import { IconChevronDown } from "./ui/ChevronIcon";
import "./chat-composer.css";
interface PermissionModeOption {
  mode: PermissionMode;
  title: string;
  description: string;
  icon: ReactNode;
  danger?: boolean;
}

/** 三档文案（software-design §8.4：官方规则式语义，非风险分类器；
 * 完全访问不得宣称「完全不再询问」——预置硬拒规则仍生效）。 */
export const PERMISSION_MODE_OPTIONS: readonly PermissionModeOption[] = [
  {
    mode: "default",
    title: "每次询问",
    description: "每个需要确认的操作都先询问",
    icon: <QuestionCircleOutlined />,
  },
  {
    mode: "accept_edits",
    title: "自动审批",
    description: "工作区内自动放行，其余按规则确认",
    icon: <SafetyCertificateOutlined />,
  },
  {
    mode: "bypass",
    title: "完全访问",
    description: "跳过工具安全确认，内置硬拒规则仍生效",
    icon: <UnlockOutlined />,
    danger: true,
  },
];

/** 首次切入完全访问的设备级确认位（二次确认只做一次）。 */
const BYPASS_ACK_KEY = "uwork.permissionMode.bypassAcknowledged";

export interface PermissionModePickerProps {
  /** null＝官方快照未回显真实档位；不得回落 accept_edits 假装。 */
  value: PermissionMode | null;
  onChange: (mode: PermissionMode) => void;
  /** 轮次运行中/等待确认：置灰不发请求（提示「轮次结束后可切换」）。 */
  disabled?: boolean;
}

export function PermissionModePicker({ value, onChange, disabled = false }: PermissionModePickerProps) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [bypassAcknowledged, setBypassAcknowledged] = useState(
    () => window.localStorage.getItem(BYPASS_ACK_KEY) === "1",
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const current = PERMISSION_MODE_OPTIONS.find((option) => option.mode === value) ?? null;

  const choose = (mode: PermissionMode) => {
    setOpen(false);
    if (mode === value) return;
    if (mode === "bypass" && !bypassAcknowledged) {
      setConfirming(true); // 首次切入完全访问：二次确认（危险弹窗默认焦点取消）
      return;
    }
    onChange(mode);
  };

  const confirmBypass = () => {
    window.localStorage.setItem(BYPASS_ACK_KEY, "1");
    setBypassAcknowledged(true);
    setConfirming(false);
    onChange("bypass");
  };

  const onPanelKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const options = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(".uw-permission-option"),
    );
    if (options.length === 0) return;
    const index = options.findIndex((node) => node === document.activeElement);
    const next = event.key === "ArrowDown"
      ? (index + 1) % options.length
      : (index - 1 + options.length) % options.length;
    event.preventDefault();
    options[next]?.focus();
  };

  const content = (
    <div className="uw-permission-panel" role="listbox" aria-label="权限模式" onKeyDown={onPanelKeyDown}>
      {PERMISSION_MODE_OPTIONS.map((option) => (
        <button
          key={option.mode}
          type="button"
          role="option"
          aria-selected={option.mode === value}
          className={`uw-permission-option${option.mode === value ? " is-selected" : ""}${option.danger === true ? " is-danger" : ""}`}
          onClick={() => choose(option.mode)}
        >
          <span className="uw-permission-option-icon">{option.icon}</span>
          <span className="uw-permission-option-text">
            <span className="uw-permission-option-title">{option.title}</span>
            <small>{option.description}</small>
          </span>
          {option.mode === value && <CheckOutlined className="uw-permission-check" />}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        trigger="click"
        placement="topLeft"
        content={content}
        rootClassName="uw-permission-popover"
      >
        <Button
          ref={triggerRef}
          size="small"
          type="text"
          className={`uw-model-trigger uw-permission-trigger${current?.danger === true ? " is-danger" : ""}`}
          aria-label="权限模式"
          aria-haspopup="listbox"
          aria-expanded={open}
          disabled={disabled}
          title={disabled ? "轮次结束后可切换" : undefined}
        >
          {current?.icon ?? <QuestionCircleOutlined />}
          {current?.title ?? "档位未知"}
          <IconChevronDown className="uw-model-trigger-caret" />
        </Button>
      </Popover>
      <Modal
        open={confirming}
        title="启用完全访问？"
        okText="启用完全访问"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ autoFocus: true }}
        onCancel={() => setConfirming(false)}
        onOk={confirmBypass}
      >
        完全访问会跳过工具安全确认，仅在信任当前任务时使用；敏感路径等内置硬拒规则仍然生效。
      </Modal>
    </>
  );
}
