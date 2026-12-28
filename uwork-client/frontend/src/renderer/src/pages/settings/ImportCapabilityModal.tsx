/**
 * 能力导入弹窗（F 泳道；§3.12.1／client-ui「我的能力」；S3 来源扩展）：两步——选择
 * 本地 zip/目录（主进程弹选择框＋传输暂存，零解析）或网络来源（git/URL/marketplace.json
 * 由主进程解析来源并暂存入 cache/）→ 消费内核预览逐项披露授权要素（不披露制品正文）
 * → 确认导入（origin=custom、confirmed=true、method=import）。
 * 落盘＝installed 不自动启用；启用走既有启停面（用户独立动作）。
 */

import { App, Button, Flex, Input, Modal, Select, Tag, Typography, theme } from "antd";
import { useEffect, useState } from "react";
import {
  importCapability,
  previewCapabilityImport,
  previewCapabilityImportPath,
  previewCapabilityImportSource,
  type CapabilityImportPreview,
  type CapabilityImportSourceInput,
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
type SourceType = "git" | "url" | "marketplace";

const SOURCE_OPTIONS: { value: SourceType; label: string }[] = [
  { value: "git", label: "Git 仓库" },
  { value: "url", label: "压缩包 URL" },
  { value: "marketplace", label: "插件市场（marketplace.json）" },
];

function reasonOf(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message !== "" ? reason.message : fallback;
}

export default function ImportCapabilityModal({
  open,
  onClose,
  onImported,
  initialPath = null,
}: {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
  /** 工作空间草稿深链预填的暂存路径（cache/import-staging/ 白名单内）。 */
  initialPath?: string | null;
}) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const [preview, setPreview] = useState<CapabilityImportPreview | null>(null);
  const [archivePath, setArchivePath] = useState<string | null>(null);
  const [busy, setBusy] = useState<ImportMode | "source" | "import" | "path" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sourceType, setSourceType] = useState<SourceType>("git");
  const [gitUrl, setGitUrl] = useState("");
  const [gitRef, setGitRef] = useState("");
  const [gitSubdir, setGitSubdir] = useState("");
  const [archiveUrl, setArchiveUrl] = useState("");
  const [manifest, setManifest] = useState("");
  const [pluginName, setPluginName] = useState("");
  const [draftPath, setDraftPath] = useState(initialPath ?? "");

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setArchivePath(null);
    setBusy(null);
    setError(null);
    setDraftPath(initialPath ?? "");
  }, [open, initialPath]);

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

  const chooseSource = async () => {
    let input: CapabilityImportSourceInput;
    if (sourceType === "git") {
      if (gitUrl.trim() === "") {
        setError("请输入 Git 仓库地址");
        return;
      }
      input = {
        source_type: "git",
        url: gitUrl.trim(),
        ...(gitRef.trim() !== "" ? { ref: gitRef.trim() } : {}),
        ...(gitSubdir.trim() !== "" ? { subdir: gitSubdir.trim() } : {}),
      };
    } else if (sourceType === "url") {
      if (archiveUrl.trim() === "") {
        setError("请输入压缩包链接");
        return;
      }
      input = { source_type: "url", url: archiveUrl.trim() };
    } else {
      if (manifest.trim() === "") {
        setError("请输入 marketplace.json 地址或本地路径");
        return;
      }
      input = {
        source_type: "marketplace",
        manifest: manifest.trim(),
        ...(pluginName.trim() !== "" ? { plugin: pluginName.trim() } : {}),
      };
    }
    setBusy("source");
    setError(null);
    try {
      applyPreview(await previewCapabilityImportSource(input));
    } catch (reason) {
      setError(`预览失败：${reasonOf(reason, "请稍后重试")}`);
    } finally {
      setBusy(null);
    }
  };

  const previewDraft = async () => {
    if (draftPath.trim() === "") {
      setError("缺少草稿路径");
      return;
    }
    setBusy("path");
    setError(null);
    try {
      applyPreview(await previewCapabilityImportPath(draftPath.trim()));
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
      message.success("已导入（未启用）；可在列表开关启用");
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
            以及 Claude Code / Qoder / WorkDeck 方言插件；也可从 Git 仓库、压缩包链接或
            插件市场清单导入。预览只展示授权要素与文件清单，不展示制品正文。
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
          {initialPath !== null && initialPath !== "" && (
            <section className="uw-import-section" aria-label="从工作空间草稿导入">
              <Typography.Title level={5}>从工作空间草稿导入</Typography.Title>
              <Flex vertical gap={token.marginXS}>
                <Typography.Text>草稿路径</Typography.Text>
                <Input aria-label="草稿路径" value={draftPath}
                  onChange={(event) => setDraftPath(event.target.value)} />
                <Flex justify="end">
                  <Button type="primary" loading={busy === "path"}
                    disabled={busy !== null && busy !== "path"}
                    onClick={() => void previewDraft()}>
                    预览草稿
                  </Button>
                </Flex>
              </Flex>
            </section>
          )}
          <section className="uw-import-section" aria-label="网络来源">
            <Typography.Title level={5}>从网络来源导入</Typography.Title>
            <Flex vertical gap={token.marginXS}>
              <Typography.Text>导入来源类型</Typography.Text>
              <Select<SourceType>
                aria-label="导入来源类型"
                value={sourceType}
                onChange={setSourceType}
                options={SOURCE_OPTIONS}
              />
              {sourceType === "git" && (
                <>
                  <Typography.Text>Git 仓库地址</Typography.Text>
                  <Input aria-label="Git 仓库地址" value={gitUrl}
                    onChange={(event) => setGitUrl(event.target.value)}
                    placeholder="https://example.com/repo.git" />
                  <Typography.Text>分支或标签（可选）</Typography.Text>
                  <Input aria-label="分支或标签（可选）" value={gitRef}
                    onChange={(event) => setGitRef(event.target.value)} />
                  <Typography.Text>子目录（可选）</Typography.Text>
                  <Input aria-label="子目录（可选）" value={gitSubdir}
                    onChange={(event) => setGitSubdir(event.target.value)} />
                </>
              )}
              {sourceType === "url" && (
                <>
                  <Typography.Text>压缩包地址（URL）</Typography.Text>
                  <Input aria-label="压缩包地址" value={archiveUrl}
                    onChange={(event) => setArchiveUrl(event.target.value)}
                    placeholder="https://example.com/plugin.zip" />
                </>
              )}
              {sourceType === "marketplace" && (
                <>
                  <Typography.Text>marketplace.json 地址或本地路径</Typography.Text>
                  <Input aria-label="marketplace.json 地址或本地路径" value={manifest}
                    onChange={(event) => setManifest(event.target.value)}
                    placeholder="https://example.com/marketplace.json 或本地文件路径" />
                  <Typography.Text>插件名称（可选）</Typography.Text>
                  <Input aria-label="插件名称（可选）" value={pluginName}
                    onChange={(event) => setPluginName(event.target.value)} />
                </>
              )}
              <Flex justify="end">
                <Button type="primary" loading={busy === "source"}
                  disabled={busy !== null && busy !== "source"}
                  onClick={() => void chooseSource()}>
                  预览网络来源
                </Button>
              </Flex>
            </Flex>
          </section>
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
            将以自定义来源导入并标记「未验证发布者」；导入后不自动启用，启用走列表开关。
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
          {preview.source_skipped.length > 0 && (
            <section className="uw-import-section" aria-label="来源跳过">
              <Typography.Title level={5}>来源跳过（{preview.source_skipped.length}）</Typography.Title>
              <ul className="uw-import-list">
                {preview.source_skipped.map((item, index) => (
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
