/**
 * 能力导入弹窗（F 泳道；§3.12.1／client-ui「我的能力」）：两步——单一本地 zip/目录
 * 来源（主进程弹选择框＋传输暂存，零解析）→ 消费内核预览逐项披露授权要素（主区常显，
 * 方言/跳过/文件清单次级折叠；不披露制品正文）→ 确认导入（origin=custom、
 * confirmed=true、method=import）。支持 kind 预选（市场按 kind 分流进入）。
 * 落盘＝installed 并按 §3.3.1 默认启用（已有显式停用保留）；启停走既有启停面。
 */

import { App, Button, Collapse, Flex, Modal, Segmented, Tag, Typography, theme } from "antd";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import {
  importCapability,
  previewCapabilityImport,
  type CapabilityImportPreview,
} from "../../queries/capabilities";

type ImportKind = CapabilityImportPreview["kind"];

const KIND_LABEL: Record<ImportKind, string> = {
  plugin: "插件",
  skill: "技能",
  connector: "连接器",
};

const KIND_HINT: Record<ImportKind | "any", string> = {
  skill: "选择本地技能包（zip 或目录），包内须含 SKILL.md。",
  connector: "选择本地连接器包（zip 或目录），包内须含 connector.json。",
  plugin: "选择本地插件包（zip 或目录），支持标准容器及 Claude Code / Qoder / WorkDeck 方言。",
  any: "选择本地能力包（zip 或目录），支持插件、技能与连接器；仅支持本地来源。",
};

const DIALECT_LABEL: Record<string, string> = {
  standard: "标准容器（Agent Plugins 1.1.0）",
  "claude-code": "Claude Code 方言",
  qoder: "Qoder 方言",
  workdeck: "WorkDeck 方言",
};

type ImportMode = "zip" | "directory";

function reasonOf(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message !== "" ? reason.message : fallback;
}

export default function ImportCapabilityModal({
  open,
  kind = null,
  onClose,
  onImported,
}: {
  open: boolean;
  kind?: ImportKind | null;
  onClose: () => void;
  onImported: () => void;
}) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const [mode, setMode] = useState<ImportMode>("zip");
  const [preview, setPreview] = useState<CapabilityImportPreview | null>(null);
  const [archivePath, setArchivePath] = useState<string | null>(null);
  const [busy, setBusy] = useState<ImportMode | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode("zip");
    setPreview(null);
    setArchivePath(null);
    setBusy(null);
    setError(null);
  }, [open]);

  const applyPreview = (result: { preview: CapabilityImportPreview; archivePath: string }) => {
    setPreview(result.preview);
    setArchivePath(result.archivePath);
  };

  const choose = async () => {
    setBusy(mode);
    setError(null);
    try {
      const result = await previewCapabilityImport(mode);
      if (result === null) return; // 用户取消选择：停留选择步
      applyPreview(result);
    } catch (reason) {
      setError(`预览失败：${reasonOf(reason, "请稍后重试")}`);
    } finally {
      setBusy(null);
    }
  };

  const changeMode = (next: ImportMode) => {
    if (busy !== null) return;
    setMode(next);
    setPreview(null);
    setArchivePath(null);
    setError(null);
  };

  const back = () => {
    setPreview(null);
    setArchivePath(null);
    setError(null);
  };

  const confirm = async () => {
    if (preview === null || archivePath === null) return;
    setBusy("import");
    setError(null);
    try {
      await importCapability({
        archive_path: archivePath,
        kind: preview.kind,
        ...(preview.display_name !== "" ? { display_name: preview.display_name } : {}),
      });
      message.success("已导入并启用");
      onImported();
      onClose();
    } catch (reason) {
      setError(`导入失败：${reasonOf(reason, "请稍后重试")}`);
      setBusy(null);
    }
  };

  const secondaryItems: { key: string; label: ReactNode; children: ReactNode }[] = [];
  if (preview !== null) {
    if (preview.dialect !== null) {
      secondaryItems.push({
        key: "dialect",
        label: "方言识别",
        children: (
          <Typography.Text>{DIALECT_LABEL[preview.dialect] ?? preview.dialect}</Typography.Text>
        ),
      });
    }
    if (preview.skipped.length > 0) {
      secondaryItems.push({
        key: "skipped",
        label: `跳过组件（${preview.skipped.length}）`,
        children: (
          <ul className="uw-import-list">
            {preview.skipped.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}
          </ul>
        ),
      });
    }
    secondaryItems.push({
      key: "entries",
      label: `文件清单（${preview.entries.length}）`,
      children: preview.entries.length === 0 ? (
        <Typography.Text type="secondary">清单为空。</Typography.Text>
      ) : (
        <ul className="uw-import-list">
          {preview.entries.map((entry, index) => <li key={`${entry}-${index}`}>{entry}</li>)}
        </ul>
      ),
    });
  }

  const title = kind === null ? "导入能力" : `导入${KIND_LABEL[kind]}`;

  return (
    <Modal
      title={title}
      open={open}
      onCancel={onClose}
      centered
      width={640}
      destroyOnHidden
      footer={preview === null ? (
        <Flex justify="end" gap={token.marginSM}>
          <Button key="cancel" onClick={onClose} disabled={busy !== null}>取消</Button>
          <Button
            key="preview"
            type="primary"
            loading={busy === mode}
            disabled={busy !== null}
            onClick={() => void choose()}
          >
            预览
          </Button>
        </Flex>
      ) : (
        <Flex justify="end" gap={token.marginSM}>
          <Button key="reselect" onClick={back} disabled={busy !== null}>重选</Button>
          <Button
            key="confirm"
            type="primary"
            loading={busy === "import"}
            onClick={() => void confirm()}
          >
            确认导入
          </Button>
        </Flex>
      )}>
      {error !== null && (
        <Typography.Paragraph type="danger" role="alert">{error}</Typography.Paragraph>
      )}
      {preview === null ? (
        <Flex vertical gap={token.marginSM}>
          <Typography.Paragraph type="secondary" className="uw-import-hint">
            {KIND_HINT[kind ?? "any"]}
          </Typography.Paragraph>
          <Flex align="center" gap={token.marginSM}>
            <Typography.Text strong>导入来源</Typography.Text>
            <Segmented<ImportMode>
              aria-label="导入来源"
              value={mode}
              disabled={busy !== null}
              onChange={changeMode}
              options={[
                { label: "zip 文件", value: "zip" },
                { label: "目录", value: "directory" },
              ]}
            />
          </Flex>
        </Flex>
      ) : (
        <>
          <div className="uw-import-head">
            <Typography.Text strong>
              {preview.display_name !== "" ? preview.display_name : "未命名能力"}
            </Typography.Text>
            <Tag>{KIND_LABEL[preview.kind]}</Tag>
          </div>
          <Typography.Paragraph type="secondary" className="uw-import-hint">
            将以自定义来源导入并标记「未验证发布者」；导入后自动启用，可在列表开关停用。
          </Typography.Paragraph>
          <section className="uw-import-section" aria-label="授权要素">
            <Typography.Title level={5}>授权要素</Typography.Title>
            {preview.authorization.length === 0 ? (
              <Typography.Text type="secondary">该能力未声明额外授权要素。</Typography.Text>
            ) : (
              <ul className="uw-import-list">
                {preview.authorization.map((item, index) => (
                  <li key={`${item.label}-${index}`}>
                    <Typography.Text strong>{item.label}</Typography.Text>
                    {item.values.length > 0 && `：${item.values.join("、")}`}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {secondaryItems.length > 0 && (
            <Collapse
              className="uw-import-section"
              size="small"
              items={secondaryItems}
            />
          )}
        </>
      )}
    </Modal>
  );
}
