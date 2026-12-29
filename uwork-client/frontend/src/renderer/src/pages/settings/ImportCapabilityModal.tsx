/**
 * 能力导入弹窗（F 泳道；§3.12.1／client-ui「我的能力」）：两步——选择本地 zip/目录
 * （主进程弹选择框＋传输暂存，零解析）→ 消费内核预览逐项披露授权要素（不披露制品正文）
 * → 确认导入（origin=custom、confirmed=true、method=import）。
 * 落盘＝installed 并按 §3.3.1 默认启用（已有显式停用保留）；启停走既有启停面。
 */

import { App, Button, Flex, Modal, Tag, Typography, theme } from "antd";
import { useEffect, useState } from "react";
import {
  importCapability,
  previewCapabilityImport,
  type CapabilityImportPreview,
} from "../../queries/capabilities";

const KIND_LABEL: Record<CapabilityImportPreview["kind"], string> = {
  plugin: "插件",
  skill: "技能",
  connector: "连接器",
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
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const [preview, setPreview] = useState<CapabilityImportPreview | null>(null);
  const [archivePath, setArchivePath] = useState<string | null>(null);
  const [busy, setBusy] = useState<ImportMode | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setArchivePath(null);
    setBusy(null);
    setError(null);
  }, [open]);

  const applyPreview = (result: { preview: CapabilityImportPreview; archivePath: string }) => {
    setPreview(result.preview);
    setArchivePath(result.archivePath);
  };

  const choose = async (mode: ImportMode) => {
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

  return (
    <Modal
      title="导入能力"
      open={open}
      onCancel={onClose}
      centered
      width={640}
      destroyOnHidden
      footer={preview === null ? (
        <Flex justify="end">
          <Button onClick={onClose} disabled={busy !== null}>取消</Button>
        </Flex>
      ) : (
        <Flex justify="end" gap={token.marginSM}>
          <Button onClick={back} disabled={busy !== null}>重选</Button>
          <Button type="primary" loading={busy === "import"} onClick={() => void confirm()}>
            确认导入
          </Button>
        </Flex>
      )}>
      {error !== null && (
        <Typography.Paragraph type="danger" role="alert">{error}</Typography.Paragraph>
      )}
      {preview === null ? (
        <>
          <Typography.Paragraph type="secondary">
            支持含 SKILL.md 的技能包、含 connector.json 的连接器包与插件包（zip 或目录），
            以及 Claude Code / Qoder / WorkDeck 方言插件。预览只展示授权要素与文件清单，不展示制品正文。
          </Typography.Paragraph>
          <div className="uw-import-actions">
            <Button loading={busy === "zip"} disabled={busy !== null && busy !== "zip"}
              onClick={() => void choose("zip")}>
              选择 zip 文件
            </Button>
            <Button loading={busy === "directory"} disabled={busy !== null && busy !== "directory"}
              onClick={() => void choose("directory")}>
              选择目录
            </Button>
          </div>
        </>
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
          {preview.dialect !== null && (
            <section className="uw-import-section" aria-label="方言识别">
              <Typography.Title level={5}>方言识别</Typography.Title>
              <Typography.Text>{DIALECT_LABEL[preview.dialect] ?? preview.dialect}</Typography.Text>
            </section>
          )}
          {preview.skipped.length > 0 && (
            <section className="uw-import-section" aria-label="跳过组件">
              <Typography.Title level={5}>跳过组件（{preview.skipped.length}）</Typography.Title>
              <ul className="uw-import-list">
                {preview.skipped.map((item, index) => (
                  <li key={`${item}-${index}`}>{item}</li>
                ))}
              </ul>
            </section>
          )}
          <section className="uw-import-section" aria-label="文件清单">
            <Typography.Title level={5}>文件清单（{preview.entries.length}）</Typography.Title>
            {preview.entries.length === 0 ? (
              <Typography.Text type="secondary">清单为空。</Typography.Text>
            ) : (
              <ul className="uw-import-list">
                {preview.entries.map((entry, index) => <li key={`${entry}-${index}`}>{entry}</li>)}
              </ul>
            )}
          </section>
        </>
      )}
    </Modal>
  );
}
