// 技能在线编辑器（§7.4 Task 17）：左文件树＋右 Monaco 编辑/预览（按扩展名映射语言）；
// SKILL.md 全文含 frontmatter 即事实源；显式保存＋脏标记；「更新技能」复用 EditInfoModal；
// published 进入须先生成草稿基线（revert）；发布＝版本号＋changelog→draft/publish（二次确认展示
// 扫描/签名闸与版本不可变影响）。
// 预览（2026-12-04 T2-1/T1-3）：共用 MarketMarkdown（react-markdown＋remark-gfm 渲染正文，
// 原文 HTML 按文本展示、不注入；frontmatter 分离为元信息卡）。
// 版式（2026-12-04 T2-2）：单一描边工作面，顶栏/主体/底栏以分隔线分区；返回入口与状态位全页唯一。

import {
  ArrowLeftOutlined,
  DeleteOutlined,
  EditOutlined,
  FileAddOutlined,
  FileTextOutlined,
  FolderAddOutlined,
  FolderOpenOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  SaveOutlined,
  SendOutlined,
  UploadOutlined,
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
  Upload,
  theme,
  type GlobalToken,
} from 'antd';
import type {DataNode} from 'antd/es/tree';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useMemo, useState, type CSSProperties} from 'react';
import {useNavigate, useParams} from 'react-router';
import {
  capabilityErrorText,
  createSkillDraftFile,
  deleteSkillDraftFile,
  getSkillDraft,
  publishSkillDraft,
  readSkillDraftFile,
  readVersionContent,
  revertSkillDraft,
  saveSkillDraftFile,
  uploadSkillDraftFile,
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
import {canEditContent, canEditInfo, canPublish} from './capabilityMeta';
import MarketMarkdown from './MarketMarkdown';
import '@/theme/market.css';

type PreviewMode = 'edit' | 'preview';
/** 文件夹上传剔除的打包噪声（与 zip 导入/插件目录同口径）。 */
const PACK_NOISE = new Set(['.DS_Store', 'Thumbs.db', '__MACOSX']);

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiRequestError
    ? capabilityErrorText(cause.problem.code, cause.problem.detail)
    : fallback;
}

/** 文件路径 → antd Tree（目录在前、文件在后，图标区分）；folders＝尚未落文件的空文件夹。 */
function buildFileTree(
  files: Array<{path: string}>,
  folders: string[],
  token: {marginXS: number},
): DataNode[] {
  interface Node {
    key: string;
    title: string;
    isFile: boolean;
    children: Node[];
  }
  const roots: Node[] = [];
  const insert = (nodes: Node[], segments: string[], fullPath: string, isFile: boolean) => {
    const [head, ...rest] = segments;
    if (rest.length === 0) {
      if (!nodes.some(node => node.title === head && node.isFile === isFile)) {
        nodes.push({key: fullPath, title: head, isFile, children: []});
      }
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
    insert(directory.children, rest, fullPath, isFile);
  };
  for (const file of files) {
    insert(roots, file.path.split('/'), file.path, true);
  }
  for (const folder of folders) {
    // 空文件夹（尚未落文件）：节点仅用于组织后续新建/上传路径
    insert(roots, folder.split('/'), `dir:${folder}`, false);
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
  const queryClient = useQueryClient();

  const draft = useQuery({
    queryKey: ['skill-draft', id],
    queryFn: () => getSkillDraft(id!),
    enabled: Boolean(id),
    retry: false,
  });

  const files = draft.data?.files ?? [];
  const capability = draft.data?.capability ?? null;
  const hasDraft = draft.data?.has_draft === true;
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [publishedSelectedPath, setPublishedSelectedPath] = useState<string | null>(null);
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
  // 文件树文件管理（D7）：新建文件/文件夹、上传单文件、上传文件夹（前端逐文件）、删除
  const [pathModal, setPathModal] = useState<'file' | 'folder' | null>(null);
  const [pathForm] = Form.useForm<{path: string}>();
  const [pendingFolders, setPendingFolders] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [treeCollapsed, setTreeCollapsed] = useState(false);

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
  const fileBusy = selectedPath !== null && (fileQuery.isLoading || fileQuery.isFetching);

  // 已发布无草稿：只读文件树由后端 published_files 提供，入口内容经 readVersionContent 读取
  const publishedVersion = draft.data?.published_version ?? null;
  const publishedReadonly = Boolean(
    draft.data && capability && !hasDraft && capability.status === 'published');
  const publishedContent = useQuery({
    queryKey: ['skill-published-content', id, publishedVersion],
    queryFn: () => readVersionContent(id!, publishedVersion!),
    enabled: Boolean(id) && publishedReadonly && publishedVersion !== null,
    retry: false,
  });
  const publishedFiles = useMemo(() => {
    if (!publishedReadonly) return [];
    const listed = draft.data?.published_files ?? [];
    if (listed.length > 0) return listed;
    if (publishedContent.data) {
      return [{path: publishedContent.data.entry_file, size: publishedContent.data.size}];
    }
    return [];
  }, [publishedReadonly, draft.data?.published_files, publishedContent.data]);
  const publishedTreeData = useMemo(
    () => buildFileTree(publishedFiles, [], {marginXS: token.marginXS}),
    [publishedFiles, token.marginXS],
  );
  useEffect(() => {
    if (!publishedReadonly) {
      setPublishedSelectedPath(null);
      return;
    }
    const paths = publishedFiles.map(file => file.path);
    if (publishedSelectedPath !== null && paths.includes(publishedSelectedPath)) return;
    if (paths.includes('SKILL.md')) {
      setPublishedSelectedPath('SKILL.md');
    } else {
      setPublishedSelectedPath(paths.length > 0 ? paths[0] : null);
    }
  }, [publishedReadonly, publishedFiles, publishedSelectedPath]);

  // 切换文件时先清空编辑态，避免旧文件内容被保存到新文件
  useEffect(() => {
    setEditorValue('');
    setSavedValue('');
  }, [selectedPath]);

  useEffect(() => {
    if (!fileQuery.data || fileQuery.data.path !== selectedPath) return;
    if (dirty) return;
    setEditorValue(fileQuery.data.content);
    setSavedValue(fileQuery.data.content);
  }, [fileQuery.data, selectedPath, dirty]);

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
    if (!id || !selectedPath || !dirty || saving || !hasDraft || fileBusy) return;
    setSaving(true);
    try {
      await saveSkillDraftFile(id, selectedPath, editorValue);
      setSavedValue(editorValue);
      // 保存后刷新查询缓存：切走再切回不得先显示旧缓存内容
      queryClient.setQueryData(['skill-draft-file', id, selectedPath], {
        path: selectedPath,
        content: editorValue,
      });
      message.success('草稿已保存（发布后市场可见）');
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
      message.success('已从最新已发布版本生成草稿基线（可编辑与发布）');
      void draft.refetch();
    } catch (cause) {
      message.error(errorText(cause, '生成草稿基线失败，请稍后重试'));
    } finally {
      setReverting(false);
    }
  };

  /** 新建文件/文件夹入口（D7）；空文件夹仅文件树占位，落文件后随草稿保存。 */
  const openPathModal = (mode: 'file' | 'folder') => {
    pathForm.resetFields();
    setPathModal(mode);
  };

  const submitPath = async () => {
    if (!id || !pathModal) return;
    const values = await pathForm.validateFields();
    const path = values.path.trim().replace(/^\/+|\/+$/g, '');
    if (!path) return;
    if (pathModal === 'folder') {
      if (!pendingFolders.includes(path)) {
        setPendingFolders(previous => [...previous, path]);
      }
      setPathModal(null);
      message.success(`文件夹 ${path} 已加入文件树（添加文件后随草稿保存）`);
      return;
    }
    try {
      await createSkillDraftFile(id, path, '');
      setPendingFolders(previous => previous.filter(folder => !path.startsWith(`${folder}/`)));
      setPathModal(null);
      message.success(`已新建 ${path}`);
      await draft.refetch();
      switchFile(path);
    } catch (cause) {
      message.error(errorText(cause, '新建文件失败，请稍后重试'));
    }
  };

  const uploadOne = async (file: File, path: string) => {
    if (!id) return;
    setUploading(true);
    try {
      await uploadSkillDraftFile(id, path, file);
      setPendingFolders(previous => previous.filter(folder => !path.startsWith(`${folder}/`)));
      message.success(`已上传 ${path}`);
      await draft.refetch();
      switchFile(path);
    } catch (cause) {
      message.error(errorText(cause, `上传失败：${path}`));
    } finally {
      setUploading(false);
    }
  };

  /** 单文件上传（根目录同名）；文件夹上传逐文件调用并剥顶层目录（与 zip 导入同口径）。 */
  const handleUpload = (file: File, fromFolder: boolean) => {
    if (!fromFolder) {
      void uploadOne(file, file.name);
      return;
    }
    const relative = (file as File & {webkitRelativePath?: string}).webkitRelativePath
      ?? file.name;
    const segments = relative.split('/').filter(Boolean);
    const path = segments.length > 1 ? segments.slice(1).join('/') : segments[0];
    if (!path || path.split('/').some(segment => PACK_NOISE.has(segment))) return;
    void uploadOne(file, path);
  };

  const removeSelectedFile = async () => {
    if (!id || !selectedPath || selectedPath === 'SKILL.md') return;
    const target = selectedPath;
    const run = async () => {
      setUploading(true);
      try {
        await deleteSkillDraftFile(id, target);
        message.success(`已删除 ${target}`);
        setSelectedPath(null);
        await draft.refetch();
      } catch (cause) {
        message.error(errorText(cause, '删除失败，请稍后重试'));
      } finally {
        setUploading(false);
      }
    };
    if (dirty) {
      modal.confirm({
        title: '存在未保存的修改',
        content: `删除 ${target} 将丢弃未保存的修改，是否继续？`,
        okText: '丢弃并删除',
        cancelText: '取消',
        onOk: () => run(),
      });
      return;
    }
    await run();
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

  const capabilityForInfo: Capability | null = capability
    ? {
        capability_id: capability.capability_id,
        kind: 'skill',
        publisher: capability.publisher,
        name: capability.name ?? capability.display_name,
        display_name: capability.display_name,
        summary: capability.summary,
        summary_override: capability.summary_override ?? null,
        status: capability.status,
        category_code: capability.category_code,
        // M10：编辑信息保存必须保留已有图标（缺省会被服务端按空串清除）
        icon_key: capability.icon_key ?? null,
      }
    : null;
  const editContentGate = capability
    ? canEditContent(capability.status, 'skill', hasDraft)
    : {allowed: true, reason: null};
  const editInfoGate = capability
    ? canEditInfo(capability.status, 'skill', hasDraft)
    : {allowed: true, reason: null};
  const publishGate = capability
    ? canPublish(capability.status, 'skill', hasDraft)
    : {allowed: true, reason: null};
  const treeData = useMemo(
    () => buildFileTree(files, pendingFolders, {marginXS: token.marginXS}),
    [files, pendingFolders, token.marginXS],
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
  // 全页唯一状态位：保存态与发布提示合并（底栏左侧）
  const noDraftReason = capability && !hasDraft
    ? capability.status === 'published'
      ? '生成草稿基线后可编辑并发布'
      : capability.status === 'retired'
        ? '已下架，不可编辑或发布'
        : '草稿工作区缺失，不可编辑或发布'
    : null;
  const retiredBlocked = !editContentGate.allowed;
  const statusText = saving
    ? '保存中…'
    : dirty
      ? '未保存修改；发布前须先保存草稿'
      : retiredBlocked
        ? noDraftReason ?? '已下架，不可发布'
        : hasDraft
          ? '已保存；草稿保存后可发布版本'
          : noDraftReason ?? '草稿保存后即可发布版本';
  const statusState = saving ? 'saving' : dirty ? 'dirty' : 'saved';
  const saveDisabledReason = !editContentGate.allowed
    ? editContentGate.reason
    : noDraftReason
      ?? (fileBusy ? '文件加载中，暂不可保存' : !dirty ? '没有需要保存的修改' : null);
  const publishDisabledReason = !publishGate.allowed
    ? publishGate.reason
    : dirty
      ? '发布前须先保存草稿'
      : null;
  // 告警栈按需渲染（含无草稿三态与加载/失败），避免空容器留下分隔线
  const showAlertStack = draft.isError
    || draft.isLoading
    || Boolean(draft.data && capability && !hasDraft);

  return (
    <div data-mk-theme={resolved} className="mk-editor-page">
      <div className="mk-editor-shell">
        {/* 顶栏（无独立卡面）：返回＋标题＋状态标签；右侧编辑/预览与编辑信息（保存/发布在底栏） */}
        <div className="mk-editor-topbar">
          <Button
            type="text"
            icon={<ArrowLeftOutlined />}
            aria-label="返回市场"
            style={controlStyle(token)}
            onClick={() => navigate('/ops/capability-market?tab=skills')}
          />
          <Typography.Text
            ellipsis
            className="mk-editor-title"
            style={{
              maxWidth: token.controlHeightLG * 9,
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
          <div style={{flex: 1, minWidth: 0}} />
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
          {capabilityForInfo && editInfoGate.allowed && (
            <Tooltip title="编辑信息（图标/描述/分类）">
              <Button
                type="text"
                icon={<EditOutlined />}
                aria-label="编辑信息"
                style={controlStyle(token)}
                onClick={() => setInfoOpen(true)}
              />
            </Tooltip>
          )}
        </div>

        {showAlertStack && (
          <div className="mk-editor-alerts">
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
          </div>
        )}

        {publishedReadonly && (
          <div className="mk-editor-body">
            {treeCollapsed ? (
              <div className="mk-editor-rail">
                <Tooltip title="展开文件树">
                  <Button
                    type="text"
                    icon={<MenuUnfoldOutlined />}
                    aria-label="展开文件树"
                    style={controlStyle(token)}
                    onClick={() => setTreeCollapsed(false)}
                  />
                </Tooltip>
              </div>
            ) : (
              <aside className="mk-editor-tree" aria-label="已发布版本文件">
                <Flex align="center" gap={token.marginXS} className="mk-editor-tree-head">
                  <span className="mk-editor-tree-title">已发布文件</span>
                  <MarketChip tone="muted">只读</MarketChip>
                  {publishedVersion && <MarketChip tone="muted">v{publishedVersion}</MarketChip>}
                  <div style={{flex: 1, minWidth: 0}} />
                  <Tooltip title="折叠文件树">
                    <Button type="text" size="small" icon={<MenuFoldOutlined />}
                      aria-label="折叠文件树" onClick={() => setTreeCollapsed(true)} />
                  </Tooltip>
                </Flex>
                <div className="mk-editor-tree-scroll">
                  {publishedFiles.length === 0 && publishedContent.isLoading ? (
                    <Skeleton active paragraph={{rows: 4}} />
                  ) : publishedFiles.length === 0 ? (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无已发布文件" />
                  ) : (
                    <Tree
                      className="mk-editor-tree-view"
                      showLine={{showLeafIcon: false}}
                      showIcon={false}
                      defaultExpandAll
                      blockNode
                      selectedKeys={publishedSelectedPath ? [publishedSelectedPath] : []}
                      treeData={publishedTreeData}
                      onSelect={keys => {
                        const key = String(keys[0] ?? '');
                        if (key && publishedFiles.some(file => file.path === key)) {
                          setPublishedSelectedPath(key);
                        }
                      }}
                    />
                  )}
                </div>
              </aside>
            )}
            <div className="mk-editor-main">
              <Flex align="center" gap={token.marginSM} className="mk-editor-main-head">
                <Typography.Text code>{publishedSelectedPath ?? '已发布版本'}</Typography.Text>
                <span className="mk-editor-hint">
                  {publishedVersion ? `只读预览（v${publishedVersion}）` : '只读预览'}
                </span>
              </Flex>
              <div className="mk-editor-content">
                {publishedVersion === null ? (
                  <Empty description="暂无已发布版本" />
                ) : publishedContent.isLoading ? (
                  <Skeleton active paragraph={{rows: 6}} />
                ) : publishedContent.isError ? (
                  <Alert
                    type="error"
                    showIcon
                    title={errorText(publishedContent.error, '已发布版本内容读取失败，请稍后重试')}
                    action={<Button onClick={() => void publishedContent.refetch()}>重试</Button>}
                  />
                ) : publishedContent.data ? (
                  publishedSelectedPath === null
                    || publishedSelectedPath === publishedContent.data.entry_file ? (
                      <div className="mk-editor-pane mk-editor-preview">
                        <MarketMarkdown source={publishedContent.data.content} />
                      </div>
                    ) : (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description="只读预览仅展示入口文件，生成草稿基线后可查看该文件"
                      />
                    )
                ) : (
                  <Empty description="暂无已发布内容" />
                )}
              </div>
            </div>
          </div>
        )}

        {draft.data && hasDraft && (
          <div className="mk-editor-body">
            {treeCollapsed ? (
              <div className="mk-editor-rail">
                <Tooltip title="展开文件树">
                  <Button
                    type="text"
                    icon={<MenuUnfoldOutlined />}
                    aria-label="展开文件树"
                    style={controlStyle(token)}
                    onClick={() => setTreeCollapsed(false)}
                  />
                </Tooltip>
              </div>
            ) : (
              <aside className="mk-editor-tree" aria-label="工作区文件">
                <Flex align="center" gap={token.marginXS} className="mk-editor-tree-head">
                  <span className="mk-editor-tree-title">工作区文件</span>
                  <div style={{flex: 1, minWidth: 0}} />
                  <Tooltip title="折叠文件树">
                    <Button type="text" size="small" icon={<MenuFoldOutlined />}
                      aria-label="折叠文件树" onClick={() => setTreeCollapsed(true)} />
                  </Tooltip>
                  <Tooltip title="新建文件">
                    <Button type="text" size="small" icon={<FileAddOutlined />}
                      aria-label="新建文件" disabled={uploading}
                      onClick={() => openPathModal('file')} />
                  </Tooltip>
                  <Tooltip title="新建文件夹">
                    <Button type="text" size="small" icon={<FolderAddOutlined />}
                      aria-label="新建文件夹" disabled={uploading}
                      onClick={() => openPathModal('folder')} />
                  </Tooltip>
                  <Upload
                    showUploadList={false}
                    multiple
                    beforeUpload={file => {
                      handleUpload(file as File, false);
                      return Upload.LIST_IGNORE;
                    }}>
                    <Tooltip title="上传文件">
                      <Button type="text" size="small" icon={<UploadOutlined />}
                        aria-label="上传文件" disabled={uploading} />
                    </Tooltip>
                  </Upload>
                  <Upload
                    showUploadList={false}
                    directory
                    beforeUpload={file => {
                      handleUpload(file as File, true);
                      return Upload.LIST_IGNORE;
                    }}>
                    <Tooltip title="上传文件夹">
                      <Button type="text" size="small" icon={<FolderOpenOutlined />}
                        aria-label="上传文件夹" disabled={uploading} />
                    </Tooltip>
                  </Upload>
                </Flex>
                <div className="mk-editor-tree-scroll">
                  <Tree
                    className="mk-editor-tree-view"
                    showLine={{showLeafIcon: false}}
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
                </div>
              </aside>
            )}
            <div className="mk-editor-main">
              <Flex align="center" gap={token.marginSM} className="mk-editor-main-head">
                <Typography.Text code>{selectedPath ?? '未选择文件'}</Typography.Text>
                {selectedPath === 'SKILL.md' && (
                  <span className="mk-editor-hint">frontmatter 为名称/描述事实源</span>
                )}
                {selectedPath !== null && selectedPath !== 'SKILL.md' && (
                  <Tooltip title="删除当前文件">
                    <Button type="text" size="small" danger icon={<DeleteOutlined />}
                      aria-label="删除当前文件" disabled={uploading}
                      onClick={() => void removeSelectedFile()} />
                  </Tooltip>
                )}
              </Flex>
              <div className="mk-editor-content">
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
                      <div className="mk-editor-pane">
                        <SimpleCodeEditor
                          value={editorValue}
                          fileName={selectedPath}
                          onChange={setEditorValue}
                        />
                      </div>
                    )}
                    {isMarkdown && previewMode === 'preview' && (
                      <div className="mk-editor-pane mk-editor-preview">
                        <MarketMarkdown source={editorValue} />
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* 底部操作区（并入同一容器）：唯一状态位＋保存/发布 */}
        <div className="mk-editor-footer">
          <span className="mk-editor-status" role="status" data-state={statusState}>
            {statusText}
          </span>
          <div style={{flex: 1, minWidth: 0}} />
          <Tooltip title={saveDisabledReason ?? undefined}>
            <span style={{display: 'inline-flex'}}>
              <Button
                icon={<SaveOutlined />}
                disabled={!hasDraft || !dirty || fileBusy || !editContentGate.allowed}
                loading={saving}
                style={controlStyle(token)}
                onClick={() => void save()}>
                保存草稿
              </Button>
            </span>
          </Tooltip>
          <Tooltip title={publishDisabledReason ?? undefined}>
            <span style={{display: 'inline-flex'}}>
              <Button
                type="primary"
                icon={<SendOutlined />}
                disabled={!hasDraft || dirty || !publishGate.allowed}
                style={controlStyle(token)}
                onClick={openPublish}>
                发布
              </Button>
            </span>
          </Tooltip>
        </div>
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
        title={pathModal === 'folder' ? '新建文件夹' : '新建文件'}
        open={pathModal !== null}
        onCancel={() => setPathModal(null)}
        onOk={() => void submitPath()}
        okText={pathModal === 'folder' ? '创建文件夹' : '创建文件'}
        centered
        width={440}
        modalRender={node => <div data-mk-theme={resolved}>{node}</div>}
        styles={{
          container: {
            background: 'var(--mk-bg-elevated)',
            border: '1px solid var(--mk-border-default)',
            boxShadow: token.boxShadowSecondary,
          },
        }}
        destroyOnHidden>
        <Form form={pathForm} layout="vertical">
          <Form.Item
            name="path"
            label={pathModal === 'folder' ? '文件夹路径' : '文件路径'}
            rules={[{required: true, message: '请输入路径'}]}
            extra={pathModal === 'folder'
              ? '空文件夹不会写入制品；在其中添加文件后随草稿保存。'
              : '扩展名须在白名单内（md/txt/json/py/sh/js/svg/png 等）；SKILL.md 直接编辑已有文件。'}>
            <Input
              placeholder={pathModal === 'folder' ? 'references' : 'references/notes.md'}
              aria-label="路径"
            />
          </Form.Item>
        </Form>
      </Modal>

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
          message.success(`已发布 v${result.version}（市场即时可见；扫描结论：${result.scan_verdict}）`);
          setPendingPublish(null);
          void draft.refetch();
        }}
        onCancel={() => setPendingPublish(null)}
      />
    </div>
  );
}
