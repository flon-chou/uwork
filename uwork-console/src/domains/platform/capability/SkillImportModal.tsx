// 技能导入弹窗（§7.4 Task 16）：支持含 SKILL.md 的 .zip 包（服务端解析建草稿）与单个 SKILL.md
// （客户端解析 frontmatter 预览后调 skills/draft 建草稿）；导入成功跳编辑器。文件 ≤100MB。
// 版式（2026-12-02 L-B）：市场 recipe 弹窗表面＋分区卡＋底部操作条按阶段右对齐。

import {InboxOutlined, ReloadOutlined} from '@ant-design/icons';
import {
  App,
  Button,
  Flex,
  Modal,
  Spin,
  Typography,
  Upload,
  theme,
  type GlobalToken,
} from 'antd';
import {useState, type CSSProperties, type ReactNode} from 'react';
import {ApiRequestError} from '@/api/http';
import {capabilityErrorText, createSkillDraft, importSkillZip} from '@/api/catalog';
import CapabilityIconPicker, {
  EMPTY_ICON_SELECTION,
  resolveIconSelection,
  type CapabilityIconSelection,
} from '@/components/capability/CapabilityIconPicker';
import CategorySelect from '@/components/capability/CategorySelect';
import MarketChip from '@/components/market/MarketChip';
import {useThemeMode} from '@/theme/ThemeProvider';
import {parseSkillMd, type ParsedSkill} from './skillParser';
import '@/theme/market.css';

const MAX_FILE_SIZE = 100 * 1024 * 1024;
type Stage = 'idle' | 'parsing' | 'parsed' | 'importing';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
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

/** 元数据键值行（标签定宽、值对齐；键名小字次要）。 */
function MetaRow({label, children}: {label: string; children: ReactNode}) {
  const {token} = theme.useToken();
  return (
    <Flex align="flex-start" gap={token.marginXS}>
      <span
        style={{
          flexShrink: 0,
          flexBasis: token.controlHeightLG * 2.4,
          color: 'var(--mk-text-tertiary)',
          fontSize: token.fontSizeSM,
        }}>
        {label}
      </span>
      <span style={{minWidth: 0, color: 'var(--mk-text-primary)', fontSize: token.fontSizeSM}}>
        {children}
      </span>
    </Flex>
  );
}

/** 导入 Skill：.md 客户端解析预览，.zip 交服务端解析；成功后回调新能力 ID 供跳转编辑器。 */
export default function SkillImportModal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: (capabilityId: string) => void;
}) {
  const {token} = theme.useToken();
  const {resolved} = useThemeMode();
  const {message} = App.useApp();
  const [stage, setStage] = useState<Stage>('idle');
  const [busy, setBusy] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ParsedSkill | null>(null);
  const [rawMd, setRawMd] = useState('');
  /** zip 导入补录的能力类别（单选；留空＝未分类）。 */
  const [category, setCategory] = useState<string | null>(null);
  /** 图标（2026-12-04 R4）：保存时才注册，随导入请求一次写入。 */
  const [iconSelection, setIconSelection] =
    useState<CapabilityIconSelection>(EMPTY_ICON_SELECTION);

  const reset = () => {
    setStage('idle');
    setSelectedFile(null);
    setParsed(null);
    setRawMd('');
    setCategory(null);
    setIconSelection(EMPTY_ICON_SELECTION);
  };

  const close = () => {
    if (stage === 'importing' || busy) return;
    reset();
    onClose();
  };

  const failureText = (cause: unknown, fallback: string) => {
    if (cause instanceof ApiRequestError) {
      return capabilityErrorText(cause.problem.code, cause.problem.detail);
    }
    return fallback;
  };

  const validateFile = (file: File): boolean => {
    if (file.size > MAX_FILE_SIZE) {
      message.error(`文件大小超出限制（${formatSize(MAX_FILE_SIZE)}），当前 ${formatSize(file.size)}`);
      return false;
    }
    const name = file.name.toLowerCase();
    if (!name.endsWith('.zip') && !name.endsWith('.md')) {
      message.error('仅支持 .zip 压缩包或单个 SKILL.md 文件');
      return false;
    }
    return true;
  };

  const handleFileSelected = async (file: File) => {
    if (!validateFile(file)) return;
    setSelectedFile(file);
    setParsed(null);
    setRawMd('');
    if (file.name.toLowerCase().endsWith('.md')) {
      setStage('parsing');
      try {
        const text = await file.text();
        setRawMd(text);
        setParsed(parseSkillMd(text));
        setStage('parsed');
      } catch (cause) {
        message.error(`SKILL.md 读取失败：${(cause as Error).message ?? String(cause)}`);
        setStage('idle');
      }
    } else {
      setStage('idle');
    }
  };

  /** 单 SKILL.md：原始全文交服务端建草稿（frontmatter 由服务端再解析一次，事实源不变）。 */
  const confirmMd = async () => {
    if (!rawMd) {
      message.warning('未检测到可导入的 SKILL.md 内容');
      return;
    }
    setBusy(true);
    try {
      // R4：保存时先注册图标；失败停留表单并可见
      const iconKey = await resolveIconSelection(null, iconSelection);
      const created = await createSkillDraft({
        skill_md_raw: rawMd,
        category_code: category,
        icon_key: iconKey,
      });
      message.success('已创建技能草稿');
      reset();
      onImported(created.capability_id);
    } catch (cause) {
      message.error(failureText(cause, '导入失败，请稍后重试'));
    } finally {
      setBusy(false);
    }
  };

  /** zip 包：服务端解析并建草稿工作区（不建版本）。 */
  const confirmZip = async () => {
    if (!selectedFile || stage === 'importing') return;
    setStage('importing');
    try {
      // R4：保存时先注册图标；失败回到可重试态并可见
      const iconKey = await resolveIconSelection(null, iconSelection);
      const created = await importSkillZip(
        selectedFile, selectedFile.name, category, iconKey);
      message.success('技能包已导入为草稿');
      reset();
      onImported(created.capability_id);
    } catch (cause) {
      setStage('idle');
      message.error(failureText(cause, '导入失败，请稍后重试'));
    }
  };

  const isZip = selectedFile !== null && selectedFile.name.toLowerCase().endsWith('.zip');
  const uploading = stage === 'importing' && isZip;

  const footer: ReactNode = (
    <Flex justify="flex-end" gap={token.marginSM}>
      {stage === 'parsed' && parsed ? (
        <>
          <Button onClick={close}>取消</Button>
          <Button type="primary" loading={busy} onClick={() => void confirmMd()}>
            确认导入并创建草稿
          </Button>
        </>
      ) : isZip ? (
        <>
          <Button onClick={reset} disabled={uploading}>重新选择</Button>
          <Button type="primary" loading={uploading} onClick={() => void confirmZip()}>
            确认导入
          </Button>
        </>
      ) : (
        <Button onClick={close}>取消</Button>
      )}
    </Flex>
  );

  return (
    <Modal
      title="导入已有 Skill"
      open={open}
      onCancel={close}
      width={600}
      destroyOnHidden
      centered
      footer={footer}
      modalRender={node => <div data-mk-theme={resolved}>{node}</div>}
      styles={{
        container: {
          background: 'var(--mk-bg-elevated)',
          border: '1px solid var(--mk-border-default)',
          boxShadow: token.boxShadowSecondary,
        },
      }}>
      <section style={sectionCard(token)}>
        <div style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM, marginBottom: token.marginSM}}>
          选择文件
        </div>
        <Upload.Dragger
          accept=".zip,.md"
          multiple={false}
          showUploadList={false}
          disabled={stage === 'parsing' || stage === 'importing' || busy}
          beforeUpload={file => {
            void handleFileSelected(file);
            return false;
          }}>
          <p className="ant-upload-drag-icon">
            <InboxOutlined />
          </p>
          <p className="ant-upload-text">点击或拖拽文件到此区域</p>
          <p className="ant-upload-hint">
            支持含 SKILL.md 的 .zip 压缩包（目录结构不限）或单个 SKILL.md 文件
          </p>
          <Typography.Text type="danger" style={{fontSize: token.fontSizeSM}}>
            文件大小限制：≤ {formatSize(MAX_FILE_SIZE)}
          </Typography.Text>
        </Upload.Dragger>
        {stage === 'parsing' && (
          <Flex align="center" gap={token.marginSM} style={{marginTop: token.marginSM}}>
            <Spin size="small" />
            <span style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>
              正在解析 SKILL.md…
            </span>
          </Flex>
        )}
        {uploading && (
          <Flex align="center" gap={token.marginSM} style={{marginTop: token.marginSM}}>
            <Spin size="small" />
            <span style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>
              正在上传并解析 .zip 包…
            </span>
          </Flex>
        )}
      </section>

      {/* 批次补录分类（.md 预览与 .zip 确认共用；留空＝未分类） */}
      {(isZip || stage === 'parsed') && (
        <section style={sectionCard(token)}>
          <Flex align="flex-start" gap={token.marginMD}>
            <CapabilityIconPicker
              value={null}
              kind="skill"
              sourceType="skill"
              onChange={setIconSelection}
              disabled={busy || stage === 'importing'}
              busy={busy && stage !== 'importing'}
              label="图标"
            />
            <div style={{flex: 1, minWidth: 0}}>
              <div style={{color: 'var(--mk-text-secondary)', fontSize: token.fontSizeSM,
                marginBottom: token.marginXXS}}>
                能力类别
              </div>
              <CategorySelect kind="skill" value={category} onChange={setCategory} />
            </div>
          </Flex>
        </section>
      )}

      {stage === 'parsed' && parsed && (
        <section style={sectionCard(token)}>
          <Flex align="center" justify="space-between" style={{marginBottom: token.marginSM}}>
            <span style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>
              检测到 SKILL.md 元数据
            </span>
            <Button type="link" size="small" icon={<ReloadOutlined />} onClick={reset}>
              重新选择
            </Button>
          </Flex>
          <Flex vertical gap={token.marginXS}>
            <MetaRow label="name">
              {parsed.name ?? <span style={{color: 'var(--mk-text-tertiary)'}}>未提供</span>}
            </MetaRow>
            <MetaRow label="display-name">
              {parsed.displayName ?? <span style={{color: 'var(--mk-text-tertiary)'}}>未提供</span>}
            </MetaRow>
            <MetaRow label="description">
              {parsed.description ?? <span style={{color: 'var(--mk-text-tertiary)'}}>未提供</span>}
            </MetaRow>
            <MetaRow label="version">
              {parsed.version ?? <span style={{color: 'var(--mk-text-tertiary)'}}>未提供</span>}
            </MetaRow>
            <MetaRow label="tags">
              {parsed.tags && parsed.tags.length > 0 ? (
                <Flex align="center" gap={token.marginXXS} wrap>
                  {parsed.tags.map(tag => <MarketChip key={tag}>{tag}</MarketChip>)}
                </Flex>
              ) : (
                <span style={{color: 'var(--mk-text-tertiary)'}}>未提供</span>
              )}
            </MetaRow>
          </Flex>
          {!parsed.name && (
            <div style={{marginTop: token.marginSM, color: 'var(--mk-warning-fg)', fontSize: token.fontSizeSM}}>
              未检测到 frontmatter 的 name，请导入后在编辑器中补充（发布前必须包含 frontmatter 与 name）。
            </div>
          )}
        </section>
      )}

      {isZip && stage !== 'importing' && (
        <section style={{...sectionCard(token), marginBottom: 0}}>
          <Flex align="center" gap={token.marginSM} wrap>
            <span style={{color: 'var(--mk-text-primary)', fontSize: token.fontSize}}>
              {selectedFile.name}
            </span>
            <MarketChip tone="primary">{formatSize(selectedFile.size)}</MarketChip>
          </Flex>
          <div style={{marginTop: token.marginSM, color: 'var(--mk-text-secondary)', fontSize: token.fontSizeSM}}>
            .zip 包由服务端解压校验：必含以 YAML frontmatter（---）开头且带 name 的 SKILL.md；
            其余文件保留原始目录结构写入草稿工作区，导入不创建版本。
          </div>
        </section>
      )}
    </Modal>
  );
}