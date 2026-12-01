// 技能导入弹窗（§7.4 Task 16）：支持含 SKILL.md 的 .zip 包（服务端解析建草稿）与单个 SKILL.md
// （客户端解析 frontmatter 预览后调 skills/draft 建草稿）；导入成功跳编辑器。文件 ≤100MB。

import {InboxOutlined, ReloadOutlined} from '@ant-design/icons';
import {App, Button, Card, Flex, Modal, Spin, Tag, Typography, Upload, theme} from 'antd';
import {useState} from 'react';
import {ApiRequestError} from '@/api/http';
import {capabilityErrorText, createSkillDraft, importSkillZip} from '@/api/catalog';
import CategorySelect from '@/components/capability/CategorySelect';
import {parseSkillMd, type ParsedSkill} from './skillParser';

const MAX_FILE_SIZE = 100 * 1024 * 1024;
type Stage = 'idle' | 'parsing' | 'parsed' | 'importing';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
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
  const {message} = App.useApp();
  const [stage, setStage] = useState<Stage>('idle');
  const [busy, setBusy] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ParsedSkill | null>(null);
  const [rawMd, setRawMd] = useState('');
  /** zip 导入补录的能力类别（单选；留空＝未分类）。 */
  const [category, setCategory] = useState<string | null>(null);

  const reset = () => {
    setStage('idle');
    setSelectedFile(null);
    setParsed(null);
    setRawMd('');
    setCategory(null);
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
      const created = await createSkillDraft({
        skill_md_raw: rawMd,
        category_code: category,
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
      const created = await importSkillZip(selectedFile, selectedFile.name, category);
      message.success('技能包已导入为草稿');
      reset();
      onImported(created.capability_id);
    } catch (cause) {
      setStage('idle');
      message.error(failureText(cause, '导入失败，请稍后重试'));
    }
  };

  const isZip = selectedFile !== null && selectedFile.name.toLowerCase().endsWith('.zip');

  return (
    <Modal title="导入已有 Skill" open={open} onCancel={close} footer={null} width={600} destroyOnHidden>
      <Flex vertical gap={token.marginSM}>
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

        {/* 批次补录分类（.md 预览与 .zip 确认共用；留空＝未分类） */}
        {(isZip || stage === 'parsed') && (
          <Flex align="center" gap={token.marginSM}>
            <Typography.Text type="secondary" style={{flexShrink: 0}}>
              能力类别
            </Typography.Text>
            <div style={{flex: 1}}>
              <CategorySelect kind="skill" value={category} onChange={setCategory} />
            </div>
          </Flex>
        )}

        {stage === 'parsing' && (
          <Flex align="center" gap={token.marginSM}>
            <Spin size="small" />
            <Typography.Text type="secondary">正在解析 SKILL.md…</Typography.Text>
          </Flex>
        )}

        {stage === 'parsed' && parsed && (
          <Card
            size="small"
            title={
              <Flex align="center" justify="space-between">
                <span>检测到 SKILL.md 元数据</span>
                <Button type="link" size="small" icon={<ReloadOutlined />} onClick={reset}>
                  重新选择
                </Button>
              </Flex>
            }>
            <Flex vertical gap={token.marginXS}>
              <Typography.Text>
                name：{parsed.name ?? <Typography.Text type="secondary">未提供</Typography.Text>}
              </Typography.Text>
              <Typography.Text>
                display-name：
                {parsed.displayName ?? <Typography.Text type="secondary">未提供</Typography.Text>}
              </Typography.Text>
              <Typography.Text>
                description：
                {parsed.description ?? <Typography.Text type="secondary">未提供</Typography.Text>}
              </Typography.Text>
              <Typography.Text>
                version：{parsed.version ?? <Typography.Text type="secondary">未提供</Typography.Text>}
              </Typography.Text>
              <Flex align="center" gap={token.marginXS} wrap>
                <Typography.Text>tags：</Typography.Text>
                {parsed.tags && parsed.tags.length > 0 ? (
                  parsed.tags.map(tag => <Tag key={tag}>{tag}</Tag>)
                ) : (
                  <Typography.Text type="secondary">未提供</Typography.Text>
                )}
              </Flex>
              {!parsed.name && (
                <Typography.Text type="warning">
                  未检测到 frontmatter 的 name，请导入后在编辑器中补充（发布前必须包含 frontmatter 与 name）。
                </Typography.Text>
              )}
            </Flex>
            <Flex justify="flex-end" gap={token.marginSM} style={{marginTop: token.marginMD}}>
              <Button onClick={close}>取消</Button>
              <Button type="primary" loading={busy} onClick={() => void confirmMd()}>
                确认导入并创建草稿
              </Button>
            </Flex>
          </Card>
        )}

        {isZip && stage !== 'importing' && (
          <Card size="small">
            <Flex align="center" gap={token.marginSM}>
              <Typography.Text>{selectedFile.name}</Typography.Text>
              <Tag color="blue">{formatSize(selectedFile.size)}</Tag>
            </Flex>
            <Typography.Paragraph type="secondary" style={{marginTop: token.marginSM, marginBottom: 0}}>
              .zip 包由服务端解压校验：必含以 YAML frontmatter（---）开头且带 name 的 SKILL.md；
              其余文件保留原始目录结构写入草稿工作区，导入不创建版本。
            </Typography.Paragraph>
            <Flex justify="flex-end" gap={token.marginSM} style={{marginTop: token.marginMD}}>
              <Button onClick={reset}>重新选择</Button>
              <Button type="primary" onClick={() => void confirmZip()}>
                确认导入
              </Button>
            </Flex>
          </Card>
        )}

        {stage === 'importing' && isZip && (
          <Flex align="center" gap={token.marginSM}>
            <Spin />
            <Typography.Text type="secondary">正在上传并解析 .zip 包…</Typography.Text>
          </Flex>
        )}
      </Flex>
    </Modal>
  );
}