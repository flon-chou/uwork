/**
 * 孤儿组件清理弹窗（§3.9/§3.18）：只读清单＋磁盘占用展示，确认后按 scope 调清理端点；
 * 执行前内核重扫，非孤儿拒。清理不自动进行，未选中的组件保留。
 */

import { App, Button, Checkbox, Modal, Typography } from "antd";
import { useEffect, useMemo, useState } from "react";
import { DangerButton } from "../../components/ui/DangerButton";

export interface OrphanComponentRow {
  capability_id: string;
  kind: string;
  version: string;
  origin?: string;
  size_bytes?: number;
  directory?: string;
  scope?: "device" | "account";
}

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const KIND_LABEL: Record<string, string> = {
  skill: "技能",
  connector: "连接器",
};

function rowKey(row: OrphanComponentRow): string {
  return `${row.scope ?? "device"}:${row.capability_id}`;
}

export default function OrphanCleanupModal({
  open,
  onClose,
  onCleaned,
}: {
  open: boolean;
  onClose: () => void;
  onCleaned: () => void;
}) {
  const { message } = App.useApp();
  const [rows, setRows] = useState<OrphanComponentRow[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const refresh = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const result = await window.uwork.capabilities.orphans();
      if (result.status !== 200) {
        setFailed(true);
        setRows([]);
        return;
      }
      const next = (Array.isArray(result.body.orphans)
        ? result.body.orphans
        : []).flatMap((item): OrphanComponentRow[] => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
        const raw = item as Record<string, unknown>;
        if (typeof raw.capability_id !== "string" || typeof raw.kind !== "string") return [];
        return [{
          capability_id: raw.capability_id,
          kind: raw.kind,
          version: typeof raw.version === "string" ? raw.version : "",
          origin: typeof raw.origin === "string" ? raw.origin : "",
          size_bytes: typeof raw.size_bytes === "number" ? raw.size_bytes : 0,
          directory: typeof raw.directory === "string" ? raw.directory : "",
          scope: raw.scope === "account" ? "account" : "device",
        }];
      });
      setRows(next);
      setSelected(new Set(next.map(rowKey)));
    } catch {
      setFailed(true);
      setRows([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setRows([]);
    setSelected(new Set());
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const chosen = useMemo(
    () => rows.filter((row) => selected.has(rowKey(row))),
    [rows, selected],
  );
  const totalBytes = useMemo(
    () => rows.reduce((sum, row) => sum + (row.size_bytes ?? 0), 0),
    [rows],
  );

  const toggle = (row: OrphanComponentRow, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(rowKey(row));
      else next.delete(rowKey(row));
      return next;
    });
  };

  const submit = async () => {
    if (chosen.length === 0) return;
    try {
      const scopes = Array.from(new Set(chosen.map((row) => row.scope ?? "device")));
      for (const scope of scopes) {
        const ids = chosen
          .filter((row) => (row.scope ?? "device") === scope)
          .map((row) => row.capability_id);
        const result = await window.uwork.capabilities.cleanupOrphans({
          capability_ids: ids,
          confirmed: true,
          scope,
        });
        if (result.status !== 200) {
          const detail = (result.body as { detail?: unknown }).detail;
          message.error(typeof detail === "string" ? detail : "孤儿组件清理失败，请重试");
          return;
        }
      }
      message.success(`已清理 ${chosen.length} 个孤儿组件`);
      onCleaned();
      onClose();
    } catch {
      message.error("孤儿组件清理失败，请稍后重试");
    }
  };

  return (
    <Modal
      open={open}
      title="清理孤儿组件"
      onCancel={onClose}
      width={640}
      footer={(
        <>
          <Button onClick={onClose}>取消</Button>
          <DangerButton
            confirmTitle="确认清理孤儿组件"
            confirmDescription={`将删除所选 ${chosen.length} 个孤儿组件及其固定目录，确认继续？`}
            okText="清理"
            disabled={chosen.length === 0}
            onConfirm={submit}
          >
            清理所选
          </DangerButton>
        </>
      )}
    >
      {loading ? (
        <Typography.Text type="secondary">孤儿组件清单读取中…</Typography.Text>
      ) : failed ? (
        <div role="alert">
          <Typography.Text type="danger">孤儿组件清单读取失败。</Typography.Text>{" "}
          <Button size="small" onClick={() => void refresh()}>重试</Button>
        </div>
      ) : rows.length === 0 ? (
        <Typography.Text type="secondary">暂无孤儿组件。</Typography.Text>
      ) : (
        <>
          <Typography.Paragraph type="secondary">
            以下组件已无引用且未单独启用，共 {rows.length} 个 · 占用 {formatBytes(totalBytes)}；
            清理前需确认，未选中的组件保留。
          </Typography.Paragraph>
          <ul className="uw-cap-list" role="list">
            {rows.map((row) => (
              <li key={rowKey(row)}>
                <Checkbox
                  checked={selected.has(rowKey(row))}
                  onChange={(event) => toggle(row, event.target.checked)}
                >
                  {KIND_LABEL[row.kind] ?? row.kind} {row.capability_id} · v{row.version} ·{" "}
                  {formatBytes(row.size_bytes)}
                </Checkbox>
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
