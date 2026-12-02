// 技能在线编辑器（§7.4 Task 17）：左文件树＋右 Monaco 编辑/预览（按扩展名映射语言）；
// SKILL.md 全文含 frontmatter 即事实源；显式保存＋脏标记；「更新技能」复用 EditInfoModal；
// published 进入须先生成草稿基线（revert）；发布＝版本号＋changelog→draft/publish（二次确认展示
// 扫描/签名闸与版本不可变影响）；预览 Markdown 一律以 React 节点渲染，不注入 HTML。
// 版式（2026-12-02 L-B）：市场 recipe 工具栏＋分区卡（r14/padding16）＋底部固定操作条。

import {
  ArrowLeftOutlined,
  EditOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
  SaveOutlined,
  SendOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Empty,
  Flex,
  Form,
  Input,
  Modal,
  Skeleton,
  Tooltip,
  Tree,
  Typography,
  theme,
  type GlobalToken,
} from 'antd';
import type {DataNode} from 'antd/es/tree';
import {useQuery} from '@tanstack/react-query';
import {createElement, useEffect, useMemo, useState, type CSSProperties, type ReactNode} from 'react';
import {useNavigate, useParams} from 'react-router';
import {
  capabilityErrorText,
  getSkillDraft,
  publishSkillDraft,
  readSkillDraftFile,
  revertSkillDraft,
  saveSkillDraftFile,
  updateCapabilityInfo,
  type Capability,
} from '@/api/catalog';
import {ApiRequestError} from '@/api/http';
import ConfirmChange, {type DiffRow} from '@/components/ConfirmChange';
import MarketChip from '@/components/market/MarketChip';
import MarketSegmented from '@/components/market/MarketSegmented';
import SimpleCodeEditor from '@/components/SimpleCodeEditor';
import StatusTag from '@/components/StatusTag';
import {useThemeMode} from '@/theme/ThemeProvider';
import EditInfoModal from './EditInfoModal';
import '@/theme/market.css';

type PreviewMode = 'edit' | 'preview';
/** antd token 按字符串取值（样式派生用；禁硬编码色值）。 */
type TokenMap = Record<string, string | number>;

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiRequestError
    ? capabilityErrorText(cause.problem.code, cause.problem.detail)
    : fallback;
}

/** 文件路径 → antd Tree（目录在前、文件在后，图标区分）。 */
function buildFileTree(
  files: Array<{path: string}>,
  token: {marginXS: number},
): DataNode[] {
  interface Node {
    key: string;
    title: string;
    isFile: boolean;
    children: Node[];
  }
  const roots: Node[] = [];
  const insert = (nodes: Node[], segments: string[], fullPath: string) => {
    const [head, ...rest] = segments;
    if (rest.length === 0) {
      nodes.push({key: fullPath, title: head, isFile: true, children: []});
      return;
    }
    let directory = nodes.find(node => !node.isFile && node.title === head);
    if (!directory) {
      directory = {
        key: `dir:${segments.join('/')}`,
        title: head,
        isFile: false,
        children: [],
      };
      nodes.push(directory);
    }
    insert(directory.children, rest, fullPath);
  };
  for (const file of files) {
    insert(roots, file.path.split('/'), file.path);
  }
  const toNodes = (nodes: Node[]): DataNode[] =>
    [...nodes]
      .sort((left, right) => (left.isFile === right.isFile
        ? left.title.localeCompare(right.title)
        : left.isFile ? 1 : -1))
      .map(node => ({
        key: node.key,
        isLeaf: node.isFile,
        title: (
          <Flex align="center" gap={token.marginXS}>
            {node.isFile ? <FileTextOutlined /> : <FolderOpenOutlined />}
            <span>{node.title}</span>
          </Flex>
        ),
        children: node.isFile ? undefined : toNodes(node.children),
      }));
  return toNodes(roots);
}

/** 分区卡（market recipe：实色内容面＋弱描边＋r14＋padding16）。 */
function sectionCard(token: GlobalToken): CSSProperties {
  return {
    background: 'var(--mk-bg-container)',
    border: '1px solid var(--mk-border-subtle)',
    borderRadius: 14,
    padding: token.padding,
    marginBottom: token.marginMD,
  };
}

/** 工具条控件几何（对齐工作台编辑器工具栏：h28 / r8 / 12.5px / 500）。 */
function controlStyle(token: GlobalToken): CSSProperties {
  return {
    height: token.controlHeight - 4,
    borderRadius: token.borderRadius + 2,
    fontSize: token.fontSizeSM + 0.5,
    fontWeight: 500,
  };
}

export default function SkillEditorPage() {
  const {token} = theme.useToken();
  const {message, modal} = App.useApp();
  const {resolved} = useThemeMode();
  const navigate = useNavigate();
  const {id} = useParams<{id: string}>();

  const draft = useQuery({
    queryKey: ['skill-draft', id],
    queryFn: () => getSkillDraft(id!),
    enabled: Boolean(id),
    retry: false,
  });

  const files = draft.data?.files ?? [];
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [editorValue, setEditorValue] = useState('');
  const [savedValue, setSavedValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [previewMode, setPreviewMode] = useState<PreviewMode>('edit');
  const [infoOpen, setInfoOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishForm] = Form.useForm<{version: string; changelog?: string}>();
  const [pendingPublish, setPendingPublish] = useState<{version: string; changelog?: string} | null>(
    null,
  );

  const dirty = selectedPath !== null && editorValue !== savedValue;
  const isMarkdown = selectedPath !== null && selectedPath.toLowerCase().endsWith('.md');

  // 文件树就绪后默认选 SKILL.md（其次首个文件）；文件被清空时复位
  useEffect(() => {
    if (!draft.data) return;
    const paths = draft.data.files.map(file => file.path);
    if (selectedPath !== null && paths.includes(selectedPath)) return;
    if (paths.includes('SKILL.md')) {
      setSelectedPath('SKILL.md');
    } else {
      setSelectedPath(paths.length > 0 ? paths[0] : null);
    }
  }, [draft.data, selectedPath]);

  const fileQuery = useQuery({
    queryKey: ['skill-draft-file', id, selectedPath],
    queryFn: () => readSkillDraftFile(id!, selectedPath!),
    enabled: Boolean(id) && selectedPath !== null,
    retry: false,
  });

  useEffect(() => {
    if (fileQuery.data && fileQuery.data.path === selectedPath) {
      setEditorValue(fileQuery.data.content);
      setSavedValue(fileQuery.data.content);
    }
  }, [fileQuery.data, selectedPath]);

  const switchFile = (path: string) => {
    if (path === selectedPath) return;
    if (dirty) {
      modal.confirm({
        title: '存在未保存的修改',
        content: `切换文件将丢弃 ${selectedPath} 的修改，是否继续？`,
        okText: '丢弃并切换',
        cancelText: '取消',
        onOk: () => setSelectedPath(path),
      });
      return;
    }
    setSelectedPath(path);
  };

  const save = async () => {
    if (!id || !selectedPath || !dirty || saving) return;
    setSaving(true);
    try {
      await saveSkillDraftFile(id, selectedPath, editorValue);
      setSavedValue(editorValue);
      message.success('草稿已保存');
      if (selectedPath === 'SKILL.md') {
        // frontmatter 为事实源：保存后刷新能力级展示字段
        void draft.refetch();
      }
    } catch (cause) {
      message.error(errorText(cause, '保存失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  const revert = async () => {
    if (!id || reverting) return;
    setReverting(true);
    try {
      await revertSkillDraft(id);
      message.success('已从最新已发布版本生成草稿基线');
      void draft.refetch();
    } catch (cause) {
      message.error(errorText(cause, '生成草稿基线失败，请稍后重试'));
    } finally {
      setReverting(false);
    }
  };

  /** 内联改展示名（§3.17 PUT info 整体替换：摘要/分类随当前值回传，不误清）。 */
  const renameCapability = async (next: string) => {
    const name = next.trim();
    if (!id || !draft.data?.capability || !name
        || name === draft.data.capability.display_name) {
      return;
    }
    try {
      await updateCapabilityInfo(id, {
        display_name: name,
        summary: draft.data.capability.summary ?? '',
        category_code: draft.data.capability.category_code ?? '',
      });
      message.success('展示名称已更新');
      void draft.refetch();
    } catch (cause) {
      message.error(errorText(cause, '名称更新失败，请稍后重试'));
      void draft.refetch();
    }
  };

  const beginPublish = async () => {
    try {
      const values = await publishForm.validateFields();
      setPublishOpen(false);
      setPendingPublish({
        version: values.version.trim(),
        changelog: values.changelog?.trim() || undefined,
      });
    } catch {
      // 校验失败：留在版本表单
    }
  };

  const capability = draft.data?.capability ?? null;
  const hasDraft = draft.data?.has_draft === true;
  const capabilityForInfo: Capability | null = capability
    ? {
        capability_id: capability.capability_id,
        kind: 'skill',
        publisher: capability.publisher,
        display_name: capability.display_name,
        summary: capability.summary,
        status: capability.status,
        category_code: capability.category_code,
      }
    : null;
  const treeData = useMemo(
    () => buildFileTree(files, {marginXS: token.marginXS}),
    [files, token.marginXS],
  );
  const publishDiff: DiffRow[] = pendingPublish
    ? [
        {field: '版本', before: draft.data?.base_version ?? '—', after: pendingPublish.version},
        {field: '变更说明', after: pendingPublish.changelog ?? '—'},
      ]
    : [];
  const openPublish = () => {
    publishForm.resetFields();
    setPublishOpen(true);
  };
  const saveStateLabel = saving ? '保存中…' : dirty ? '未保存修改' : '已保存';

  return (
    <div
      data-mk-theme={resolved}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: token.marginMD,
        height: '100%',
        minHeight: 0,
      }}>
      {/* 工具栏：返回＋可编辑标题＋状态胶囊＋保存态；右侧编辑/预览与保存/发布（h28 r8） */}
      <div
        style={{
          flex: 'none',
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: token.marginSM,
          background: 'var(--mk-bg-container)',
          border: '1px solid var(--mk-border-subtle)',
          borderRadius: 14,
          paddingBlock: token.paddingSM,
          paddingInline: token.padding,
        }}>
        <Button
          type="text"
          icon={<ArrowLeftOutlined />}
          aria-label="返回市场"
          style={controlStyle(token)}
          onClick={() => navigate('/ops/capability-market')}
        />
        <Typography.Text
          editable={capability
            ? {tooltip: '点击修改展示名称', onChange: value => void renameCapability(value)}
            : false}
          ellipsis
          style={{
            // 标题最大宽（对齐工作台编辑器工具栏标题 360）
            maxWidth: token.controlHeightLG * 9,
            margin: 0,
            color: 'var(--mk-text-primary)',
            fontSize: token.fontSizeLG,
            fontWeight: token.fontWeightStrong,
            letterSpacing: '-0.015em',
          }}>
          {capability?.display_name ?? '技能编辑器'}
        </Typography.Text>
        {capability && <StatusTag status={capability.status} />}
        {hasDraft && draft.data?.base_version && (
          <MarketChip tone="muted">基于 v{draft.data.base_version} 的草稿</MarketChip>
        )}
        <span
          style={{
            color: dirty ? 'var(--mk-warning-fg)' : 'var(--mk-text-tertiary)',
            fontSize: token.fontSizeSM,
            whiteSpace: 'nowrap',
          }}>
          {saveStateLabel}
        </span>
        <div style={{flex: 1}} />
        {isMarkdown && (
          <MarketSegmented
            ariaLabel="编辑或预览"
            value={previewMode}
            onChange={value => setPreviewMode(value as PreviewMode)}
            options={[
              {label: '编辑', value: 'edit'},
              {label: '预览', value: 'preview'},
            ]}
          />
        )}
        {capabilityForInfo && (
          <Tooltip title="编辑信息（摘要/分类）">
            <Button
              type="text"
              icon={<EditOutlined />}
              aria-label="编辑信息"
              style={controlStyle(token)}
              onClick={() => setInfoOpen(true)}
            />
          </Tooltip>
        )}
        <Button
          icon={<SaveOutlined />}
          disabled={!dirty}
          loading={saving}
          style={controlStyle(token)}
          onClick={() => void save()}>
          保存
        </Button>
        <Button
          type="primary"
          icon={<SendOutlined />}
          disabled={!hasDraft || dirty}
          style={controlStyle(token)}
          onClick={openPublish}>
          发布
        </Button>
      </div>

      {draft.isError && (
        <Alert
          type="error"
          showIcon
          title={errorText(draft.error, '草稿信息加载失败，请稍后重试')}
          action={<Button onClick={() => void draft.refetch()}>重试</Button>}
        />
      )}

      {draft.isLoading && <Skeleton active paragraph={{rows: 6}} />}

      {draft.data && capability && !hasDraft && capability.status === 'published' && (
        <Alert
          type="info"
          showIcon
          title="该技能已发布；编辑前须从最新已发布版本生成草稿基线"
          description="生成后将复制最新已发布版本的 SKILL.md 与资源到草稿工作区，不会影响线上版本。"
          action={
            <Button type="primary" loading={reverting} onClick={() => void revert()}>
              生成草稿基线
            </Button>
          }
        />
      )}

      {draft.data && capability && !hasDraft && capability.status === 'retired' && (
        <Alert type="warning" showIcon title="该技能已下架，不能编辑或发布草稿" />
      )}

      {draft.data && capability && !hasDraft && capability.status === 'draft' && (
        <Alert type="error" showIcon title="草稿工作区缺失，请重新创建技能草稿" />
      )}

      {draft.data && hasDraft && (
        <Flex gap={token.marginMD} align="stretch" style={{flex: 1, minHeight: 0}}>
          <section
            style={{
              ...sectionCard(token),
              width: token.controlHeightLG * 6,
              flexShrink: 0,
              marginBottom: 0,
              minHeight: 0,
              overflow: 'auto',
            }}>
            <div style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>
              工作区文件
            </div>
            <Tree
              showIcon={false}
              defaultExpandAll
              blockNode
              selectedKeys={selectedPath ? [selectedPath] : []}
              treeData={treeData}
              onSelect={keys => {
                const key = String(keys[0] ?? '');
                if (key && files.some(file => file.path === key)) {
                  switchFile(key);
                }
              }}
            />
          </section>
          <section
            style={{
              ...sectionCard(token),
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              marginBottom: 0,
              display: 'flex',
              flexDirection: 'column',
            }}>
            <Flex align="center" gap={token.marginSM} wrap style={{flex: 'none'}}>
              <Typography.Text code>{selectedPath ?? '未选择文件'}</Typography.Text>
              {selectedPath === 'SKILL.md' && (
                <span style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>
                  frontmatter 为名称/描述事实源
                </span>
              )}
            </Flex>
            <div style={{flex: 1, minHeight: 0, display: 'flex', marginTop: token.marginSM}}>
              {fileQuery.isLoading && selectedPath !== null ? (
                <Skeleton active paragraph={{rows: 6}} />
              ) : fileQuery.isError ? (
                <Alert
                  type="error"
                  showIcon
                  title={errorText(fileQuery.error, '文件读取失败')}
                  action={<Button onClick={() => void fileQuery.refetch()}>重试</Button>}
                />
              ) : selectedPath === null ? (
                <Empty description="工作区暂无文件" />
              ) : (
                <>
                  {(previewMode === 'edit' || !isMarkdown) && (
                    <div style={{flex: 1, minWidth: 0, minHeight: 0}}>
                      <SimpleCodeEditor
                        value={editorValue}
                        fileName={selectedPath}
                        onChange={setEditorValue}
                      />
                    </div>
                  )}
                  {isMarkdown && previewMode === 'preview' && (
                    <div style={{flex: 1, minWidth: 0, minHeight: 0, overflow: 'auto'}}>
                      <MarkdownPreview source={editorValue} />
                    </div>
                  )}
                </>
              )}
            </div>
          </section>
        </Flex>
      )}

      {/* 底部固定操作条：保存草稿 / 发布 / 返回（页面内恒可见） */}
      <div
        style={{
          flex: 'none',
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: token.marginSM,
          background: 'var(--mk-bg-container)',
          border: '1px solid var(--mk-border-subtle)',
          borderRadius: 14,
          paddingBlock: token.paddingSM,
          paddingInline: token.padding,
        }}>
        <Button style={controlStyle(token)} onClick={() => navigate('/ops/capability-market')}>
          返回
        </Button>
        <span style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>
          {dirty ? '存在未保存修改；发布前须先保存草稿' : '草稿保存后即可发布版本'}
        </span>
        <div style={{flex: 1}} />
        <Button
          icon={<SaveOutlined />}
          disabled={!dirty}
          loading={saving}
          style={controlStyle(token)}
          onClick={() => void save()}>
          保存草稿
        </Button>
        <Button
          type="primary"
          icon={<SendOutlined />}
          disabled={!hasDraft || dirty}
          style={controlStyle(token)}
          onClick={openPublish}>
          发布
        </Button>
      </div>

      {capabilityForInfo && (
        <EditInfoModal
          capability={capabilityForInfo}
          open={infoOpen}
          onClose={() => setInfoOpen(false)}
          onSaved={() => void draft.refetch()}
        />
      )}

      <Modal
        title="发布技能版本"
        open={publishOpen}
        onCancel={() => setPublishOpen(false)}
        onOk={() => void beginPublish()}
        okText="下一步：二次确认"
        centered
        modalRender={node => <div data-mk-theme={resolved}>{node}</div>}
        styles={{
          container: {
            background: 'var(--mk-bg-elevated)',
            border: '1px solid var(--mk-border-default)',
            boxShadow: token.boxShadowSecondary,
          },
        }}
        destroyOnHidden>
        <Form form={publishForm} layout="vertical">
          <Form.Item
            label="版本号"
            name="version"
            rules={[
              {required: true, message: '版本号必填'},
              {
                pattern: /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/,
                message: '须为语义化版本（如 1.2.0），且严格大于当前最新版本',
              },
            ]}>
            <Input placeholder="如 1.0.0" />
          </Form.Item>
          <Form.Item label="变更说明" name="changelog">
            <Input.TextArea rows={3} maxLength={500} placeholder="本次发布包含的修改（可留空）" />
          </Form.Item>
        </Form>
      </Modal>

      <ConfirmChange
        open={pendingPublish !== null}
        title={`发布技能 v${pendingPublish?.version ?? ''}`}
        diffRows={publishDiff}
        impact={[
          '发布将重新执行结构扫描与 Ed25519 签名；扫描或签名失败会拒绝发布，草稿工作区保留可修复。',
          '发布成功后草稿工作区清空，能力市场可见该版本；版本发布后不可修改（版本不可变）。',
        ]}
        confirmText="确认发布"
        onConfirm={async () => {
          if (!id || !pendingPublish) return;
          const result = await publishSkillDraft(
            id, pendingPublish.version, pendingPublish.changelog);
          message.success(`已发布 v${result.version}（扫描结论：${result.scan_verdict}）`);
          setPendingPublish(null);
          void draft.refetch();
        }}
        onCancel={() => setPendingPublish(null)}
      />
    </div>
  );
}

/** 极简 Markdown 预览：全部以 React 节点渲染（原文 HTML 一律当文本），不注入 HTML，天然净化。 */
function MarkdownPreview({source}: {source: string}) {
  const token = theme.useToken().token as unknown as TokenMap;
  const blocks = useMemo(() => renderMarkdown(source, token), [source, token]);
  return (
    <div style={{fontSize: token.fontSize, lineHeight: token.lineHeight}}>
      {blocks.length > 0 ? blocks : <Empty description="暂无内容" />}
    </div>
  );
}

function isBlockStart(line: string): boolean {
  return /^(#{1,6}\s|```|---+\s*$|>\s?|[-*+]\s|\d+\.\s)/.test(line);
}

function renderMarkdown(source: string, token: TokenMap): ReactNode[] {
  const lines = source.split(/\r?\n/);
  const nodes: ReactNode[] = [];
  let index = 0;
  let key = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === '') {
      index++;
      continue;
    }
    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      const code: string[] = [];
      index++;
      while (index < lines.length && !lines[index].startsWith('```')) {
        code.push(lines[index]);
        index++;
      }
      index++; // 跳过闭合围栏
      nodes.push(
        <pre
          key={key++}
          style={{
            background: String(token.colorFillTertiary),
            borderRadius: Number(token.borderRadius),
            padding: token.paddingSM,
            overflow: 'auto',
          }}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      nodes.push(
        createElement(
          `h${heading[1].length}`,
          {key: key++, style: {margin: `${token.marginSM}px 0`}},
          renderInline(heading[2], token),
        ),
      );
      index++;
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      nodes.push(<hr key={key++} style={{borderColor: String(token.colorBorderSecondary)}} />);
      index++;
      continue;
    }
    if (line.startsWith('>')) {
      const quote: string[] = [];
      while (index < lines.length && lines[index].startsWith('>')) {
        quote.push(lines[index].replace(/^>\s?/, ''));
        index++;
      }
      nodes.push(
        <blockquote
          key={key++}
          style={{
            borderLeft: `3px solid ${String(token.colorBorder)}`,
            margin: 0,
            paddingLeft: token.paddingSM,
            color: String(token.colorTextSecondary),
          }}>
          {renderInline(quote.join('\n'), token)}
        </blockquote>,
      );
      continue;
    }
    if (/^[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^[-*+]\s+/, ''));
        index++;
      }
      nodes.push(
        <ul key={key++} style={{margin: `${token.marginXS}px 0`, paddingLeft: token.paddingLG}}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, token)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\d+\.\s+/, ''));
        index++;
      }
      nodes.push(
        <ol key={key++} style={{margin: `${token.marginXS}px 0`, paddingLeft: token.paddingLG}}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, token)}</li>
          ))}
        </ol>,
      );
      continue;
    }
    const paragraph: string[] = [line];
    index++;
    while (index < lines.length && lines[index].trim() !== '' && !isBlockStart(lines[index])) {
      paragraph.push(lines[index]);
      index++;
    }
    nodes.push(<p key={key++}>{renderInline(paragraph.join(' '), token)}</p>);
  }
  return nodes;
}

/** 行内解析：**加粗**、`code`、[文本](URL)；链接仅放行 http(s)/站内路径，其余按纯文本展示。 */
function renderInline(text: string, token: TokenMap): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const piece = match[0];
    if (piece.startsWith('**')) {
      nodes.push(<strong key={key++}>{piece.slice(2, -2)}</strong>);
    } else if (piece.startsWith('`')) {
      nodes.push(
        <code
          key={key++}
          style={{
            background: String(token.colorFillTertiary),
            borderRadius: Number(token.borderRadiusSM),
            padding: '0 4px',
          }}>
          {piece.slice(1, -1)}
        </code>,
      );
    } else {
      const label = piece.slice(1, piece.indexOf(']'));
      const url = piece.slice(piece.indexOf('](') + 2, -1);
      if (/^(https?:\/\/|\/|#)/.test(url)) {
        nodes.push(
          <a key={key++} href={url} target="_blank" rel="noreferrer">
            {label}
          </a>,
        );
      } else {
        nodes.push(<span key={key++}>{label}（{url}）</span>);
      }
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}