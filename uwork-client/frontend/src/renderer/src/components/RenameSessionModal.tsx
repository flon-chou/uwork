/** 会话手动改名（2026-12 会话运行时整改；设计 §8.17.5）。
 * 会话行菜单与聊天顶栏共用同一弹窗与内核 `PATCH /v1/sessions/{id}/title`。
 */

import { Input, Modal, Typography } from "antd";
import { useEffect, useState } from "react";
import { detailOf } from "../api";

const MAX_TITLE_GRAPHEMES = 50;

/** UAX #29 字素簇计数（与服务端 regex \\X 同口径；不回退到 UTF-16 长度）。 */
export function graphemeCount(text: string): number {
  const Segmenter = (Intl as unknown as {
    Segmenter?: new (
      locale?: string,
      options?: { granularity: "grapheme" },
    ) => { segment(input: string): Iterable<unknown> };
  }).Segmenter;
  if (typeof Segmenter === "function") {
    return Array.from(new Segmenter("zh", { granularity: "grapheme" }).segment(text)).length;
  }
  return Array.from(text).length;
}

export interface RenameSessionModalProps {
  open: boolean;
  sessionId: string | null;
  initialName: string;
  onClose: () => void;
  onRenamed: (title: string) => void;
}

export function RenameSessionModal({
  open, sessionId, initialName, onClose, onRenamed,
}: RenameSessionModalProps) {
  const [value, setValue] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setValue(initialName);
    setError(null);
    setSaving(false);
  }, [open, initialName]);

  const count = graphemeCount(value.trim());
  const submit = async (): Promise<void> => {
    if (sessionId === null || saving) return;
    const name = value.trim();
    if (count < 1 || count > MAX_TITLE_GRAPHEMES) {
      setError("会话标题须为 1–50 个字符");
      return;
    }
    setSaving(true);
    try {
      const result = await window.uwork.chat.renameSession({ sessionId, name });
      if (result.status !== 200) {
        setError(detailOf(result));
        return;
      }
      const title = (result.body as { title?: unknown }).title;
      onRenamed(typeof title === "string" && title !== "" ? title : name);
    } catch {
      setError("改名失败，请重试");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="重命名会话"
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      onOk={() => void submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      <Input
        autoFocus
        value={value}
        placeholder="输入会话名称"
        aria-label="会话名称"
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
        }}
        onPressEnter={() => void submit()}
      />
      <div className="uw-session-rename-meta">
        <Typography.Text type={error === null ? "secondary" : "danger"} className="uw-session-rename-hint">
          {error ?? "1–50 个字符，可与其他会话重名"}
        </Typography.Text>
        <Typography.Text type="secondary" className="uw-session-rename-count">
          {count}/50
        </Typography.Text>
      </div>
    </Modal>
  );
}