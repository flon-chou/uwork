// 插件两阶段上传弹窗（§7.4：select 选 zip/目录 → confirm 解析预览＋补录 → 存草稿）。
// 上传新版复用同弹窗：阶段一回带既有能力投影即进入沿用态（身份信息沿用、展示字段可改）。
// 版本不可变：同版本草稿行内替换、其余状态确认将被拒（前端预告，服务端强判）。

import {FolderOpenOutlined, InboxOutlined, RedoOutlined} from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Descriptions,
  Flex,
  Form,
  Input,
  Modal,
  Space,
  Tag,
  Tooltip,
  Typography,
  Upload,
  theme,
} from 'antd';
import {useRef, useState} from 'react';
import {ApiRequestError} from '@/api/http';
import {
  capabilityErrorText,
  confirmPluginUpload,
  uploadPluginZip,
  type PluginExistingCapability,
  type PluginParseResult,
  type PluginUploadStaging,
} from '@/api/catalog';
import CapabilityIconPicker, {
  EMPTY_ICON_SELECTION,
  resolveIconSelection,
  type CapabilityIconSelection,
} from '@/components/capability/CapabilityIconPicker';
import CategorySelect from '@/components/capability/CategorySelect';
import StatusTag from '@/components/StatusTag';
import {useThemeMode} from '@/theme/ThemeProvider';
import {PLUGIN_UPLOAD_MAX_BYTES, packDirectoryToZip} from './pluginDirectoryPack';
import '@/theme/market.css';

type Stage = 'select' | 'confirm';

/** 暂存解析结果的预填面（T3-2）：清单 summary 默认值（服务端已归一，空白为 null）。 */
interface PluginParseResultWithDefault extends PluginParseResult {
  default_summary?: string | null;
}

/** 字节量人类可读化（上传/制品大小展示）。 */
function readableSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export default function PluginUploadModal({
  open,
  onClose,
  onUploaded,
}: {
  open: boolean;
  onClose: () => void;
  /** 确认成功（能力/草稿已写入）；调用方刷新列表 */
  onUploaded: () => void;
}) {
  const {token} = theme.useToken();
  const {resolved} = useThemeMode();
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，UI-13）
  const [stage, setStage] = useState<Stage>('select');
  const [staging, setStaging] = useState<PluginUploadStaging | null>(null);
  const [existing, setExisting] = useState<PluginExistingCapability | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [publisher, setPublisher] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [summary, setSummary] = useState('');
  const [categoryCode, setCategoryCode] = useState<string | null>(null);
  const [iconSelection, setIconSelection] =
    useState<CapabilityIconSelection>(EMPTY_ICON_SELECTION);
  const directoryInputRef = useRef<HTMLInputElement | null>(null);

  const resetAll = () => {
    setStage('select');
    setStaging(null);
    setExisting(null);
    setBusy(false);
    setError(null);
    setPublisher('');
    setDisplayName('');
    setSummary('');
    setCategoryCode(null);
    setIconSelection(EMPTY_ICON_SELECTION);
  };
  const handleClose = () => {
    resetAll();
    onClose();
  };
  const backToSelect = () => {
    setStaging(null);
    setExisting(null);
    setError(null);
    setPublisher('');
    setDisplayName('');
    setSummary('');
    setCategoryCode(null);
    setIconSelection(EMPTY_ICON_SELECTION);
    setStage('select');
  };

  const handleUpload = async (blob: Blob, filename: string) => {
    if (blob.size > PLUGIN_UPLOAD_MAX_BYTES) {
      message.error(
        `插件包不能超过 ${readableSize(PLUGIN_UPLOAD_MAX_BYTES)}，当前 ${readableSize(blob.size)}`,
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const staged = await uploadPluginZip(blob, filename);
      const manifest = staged.parse_result.manifest;
      const parseResult = staged.parse_result as PluginParseResultWithDefault;
      setStaging(staged);
      setExisting(staged.existing_capability);
      // 沿用态：身份信息以既有行为准（发布者不可改）；首发态：发布者待补录
      setPublisher(staged.existing_capability?.publisher ?? '');
      setDisplayName(
        staged.existing_capability?.display_name ?? manifest.display_name ?? '',
      );
      // 摘要：既有能力回显优先（沿用态），否则用清单作者声明默认值预填（T3-2，可改）
      setSummary(staged.existing_capability?.summary ?? parseResult.default_summary ?? '');
      setCategoryCode(staged.existing_capability?.category_code ?? null);
      setStage('confirm');
    } catch (e) {
      setError(
        e instanceof ApiRequestError
          ? capabilityErrorText(e.problem.code, e.problem.detail)
          : '插件上传失败，请稍后重试',
      );
    } finally {
      setBusy(false);
    }
  };

  /** 目录选择 → 剔除系统杂物打包 → 同一上传链。 */
  const handleDirectoryPick = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    // 允许连续重选同一目录：消费完即清空 value
    event.target.value = '';
    if (files.length === 0) return;
    try {
      setBusy(true);
      setError(null);
      const {blob, name} = await packDirectoryToZip(files);
      setBusy(false);
      await handleUpload(blob, name);
    } catch (err) {
      setBusy(false);
      setError(`目录打包失败：${(err as Error).message}`);
    }
  };

  const confirm = async () => {
    if (!staging) return;
    if (!publisher.trim()) {
      message.warning('请填写发布者');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // R4：保存时才注册图标；失败停留确认页并可见（不静默丢图标）
      const iconKey = await resolveIconSelection(
        existing?.icon_key ?? null, iconSelection);
      const result = await confirmPluginUpload({
        staging_key: staging.staging_key,
        publisher: publisher.trim(),
        // 空串＝清除分类/摘要；分类 null 亦按清除处理（与表单受控值一致）
        category_code: categoryCode ?? '',
        display_name: displayName.trim() || undefined,
        // 描述覆盖（V38）：仅当相对预填基线有改动才提交（写覆盖/清除）；未改动省略该键，
        // 避免把清单派生摘要误写成 summary_override 而冻结自动刷新（服务端缺省＝不写覆盖）。
        summary: summary.trim() === (existing?.summary
          ?? (staging.parse_result as PluginParseResultWithDefault).default_summary ?? '').trim()
          ? undefined
          : summary,
        // 携带即改（空串＝清除）；沿用态未改动时回传原键
        icon_key: iconKey ?? '',
      });
      message.success(
        result.replaced_draft_version
          ? `已替换同版本草稿 v${result.version}，发布后市场可见`
          : `插件草稿已创建（v${result.version}），发布后市场可见`,
      );
      resetAll();
      onUploaded();
    } catch (e) {
      setError(
        e instanceof ApiRequestError
          ? capabilityErrorText(e.problem.code, e.problem.detail)
          : '确认失败，请稍后重试',
      );
    } finally {
      setBusy(false);
    }
  };

  const manifest = staging?.parse_result.manifest;
  const clash = manifest?.version
    ? existing?.versions.find(item => item.version === manifest.version)
    : undefined;
  const clashBlocked = Boolean(clash && clash.status !== 'draft');
  const isUpgrade = existing !== null;

  return (
    <Modal
      title={stage === 'select' ? '上传插件' : '确认插件信息'}
      open={open}
      onCancel={() => {
        if (!busy) handleClose();
      }}
      width={stage === 'select' ? 560 : 720}
      destroyOnHidden
      centered
      modalRender={node => <div data-mk-theme={resolved}>{node}</div>}
      styles={{
        container: {
          background: 'var(--mk-bg-elevated)',
          border: '1px solid var(--mk-border-default)',
          boxShadow: token.boxShadowSecondary,
        },
      }}
      footer={
        stage === 'select'
          ? null
          : (
            <Space>
              <Button icon={<RedoOutlined />} disabled={busy} onClick={backToSelect}>
                重新选择
              </Button>
              <Tooltip
                title={clashBlocked
                  ? `版本 v${clash?.version} 已存在且不可覆盖，请升级版本号后重新上传`
                  : undefined}>
                <span>
                  <Button type="primary" loading={busy} disabled={clashBlocked} onClick={confirm}>
                    存为草稿
                  </Button>
                </span>
              </Tooltip>
            </Space>
          )
      }>
      {stage === 'select' ? (
        <div>
          <Upload.Dragger
            accept=".zip"
            showUploadList={false}
            disabled={busy}
            beforeUpload={file => {
              void handleUpload(file, file.name);
              return Upload.LIST_IGNORE;
            }}>
            <p className="ant-upload-drag-icon">
              <InboxOutlined />
            </p>
            <p className="ant-upload-text">点击或拖拽插件 zip 包上传</p>
            <p className="ant-upload-hint">
              根目录须含 capability.json 与 plugin.json · 上限 {readableSize(PLUGIN_UPLOAD_MAX_BYTES)} · 上传后解析校验
            </p>
          </Upload.Dragger>
          <div
            style={{
              textAlign: 'center',
              margin: `${token.marginSM}px 0`,
              color: token.colorTextTertiary,
              fontSize: token.fontSizeSM,
            }}>
            或
          </div>
          <Button
            block
            icon={<FolderOpenOutlined />}
            disabled={busy}
            onClick={() => directoryInputRef.current?.click()}>
            选择插件目录（自动打包上传）
          </Button>
          {/* webkitdirectory 为非标准属性，经 ref 显式挂载避免类型声明依赖 */}
          <input
            ref={el => {
              directoryInputRef.current = el;
              if (el) el.setAttribute('webkitdirectory', '');
            }}
            type="file"
            multiple
            style={{display: 'none'}}
            onChange={handleDirectoryPick}
          />
          <div
            style={{
              marginTop: token.marginXS,
              fontSize: token.fontSizeSM,
              color: token.colorTextTertiary,
              textAlign: 'center',
            }}>
            目录会以所选文件夹为容器根打包（自动剔除 .DS_Store / __MACOSX / Thumbs.db）
          </div>
          {error && (
            <Alert type="error" showIcon title={error} style={{marginTop: token.marginMD}} />
          )}
          {busy && (
            <div style={{marginTop: token.marginMD, textAlign: 'center'}}>
              <Typography.Text type="secondary">正在上传并解析校验…</Typography.Text>
            </div>
          )}
        </div>
      ) : (
        staging && manifest && (
          <div>
            <Alert
              type="success"
              showIcon
              style={{marginBottom: token.marginMD}}
              title="解析校验通过"
              description={
                isUpgrade
                  ? `识别为既有插件「${existing.display_name}」，本次登记 v${manifest.version}；发布者等身份信息沿用`
                  : '以下为云端解析的清单与扫描结论，请补录发布者与分类后存为草稿。'
              }
            />
            {isUpgrade && (
              <div style={{marginBottom: token.marginMD}}>
                <Space size={4} wrap>
                  <Typography.Text type="secondary">当前状态</Typography.Text>
                  <StatusTag status={existing.status} />
                  {existing.category_code && (
                    <Tag style={{marginInlineEnd: 0}}>分类 {existing.category_code}</Tag>
                  )}
                </Space>
              </div>
            )}
            {clash && clash.status !== 'draft' && (
              <Alert
                type="warning"
                showIcon
                style={{marginBottom: token.marginMD}}
                title={`版本 v${clash.version} 已存在且不可覆盖（版本不可变）`}
                description="确认将被拒绝；请升级版本号后重新上传。"
              />
            )}
            {clash && clash.status === 'draft' && (
              <Alert
                type="info"
                showIcon
                style={{marginBottom: token.marginMD}}
                title={`同版本草稿 v${clash.version} 将被替换`}
                description="草稿尚未发布，替换不烧版本号。"
              />
            )}
            <Descriptions
              size="small"
              column={2}
              bordered
              style={{marginBottom: token.marginMD}}
              items={[
                {
                  key: 'id',
                  label: '能力标识',
                  children: <Typography.Text code>{manifest.capability_id}</Typography.Text>,
                },
                {
                  key: 'name',
                  label: '名称',
                  children: staging.parse_result.name || manifest.display_name || '—',
                },
                {key: 'version', label: '版本', children: `v${manifest.version}`},
                {key: 'entries', label: '条目数', children: String(staging.parse_result.entry_count)},
                {
                  key: 'size',
                  label: '解压大小',
                  children: readableSize(staging.parse_result.uncompressed_bytes),
                },
                {
                  key: 'scan',
                  label: '扫描结论',
                  children: <Tag color="success">{staging.parse_result.scan_verdict}</Tag>,
                },
                {
                  key: 'permissions',
                  label: '权限声明',
                  children:
                    manifest.permissions && manifest.permissions.length > 0
                      ? (
                        <Space size={4} wrap>
                          {manifest.permissions.map(item => (
                            <Tag key={item} style={{marginInlineEnd: 0}}>{item}</Tag>
                          ))}
                        </Space>
                      )
                      : '未声明',
                },
              ]}
            />
            <div style={{fontWeight: 600, marginBottom: token.marginXS}}>
              标准组件（skills/ · mcp.json）
            </div>
            {staging.parse_result.components.skills.length === 0
              && staging.parse_result.components.connectors.length === 0 && (
                <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                  无随包组件
                </Typography.Text>
              )}
            <Space size={[4, 4]} wrap style={{marginBottom: token.marginMD}}>
              {staging.parse_result.components.skills.map(item => {
                const name = item.name ?? item.path ?? '';
                const path = item.path && item.path !== name ? `（${item.path}）` : '';
                return (
                  <Tag key={`skill-${item.path ?? name}`} color="green" style={{marginInlineEnd: 0}}>
                    技能 · {name}{path}
                  </Tag>
                );
              })}
              {staging.parse_result.components.connectors.map(item => {
                const name = item.name ?? item.path ?? '';
                const transport = item.transport ?? '—';
                return (
                  <Tag key={`connector-${item.path ?? name}-${name}`} color="blue" style={{marginInlineEnd: 0}}>
                    连接器 · {name}（{transport}）
                  </Tag>
                );
              })}
            </Space>
            <Form layout="vertical">
              <Form.Item label="发布者" required={!isUpgrade} style={{marginBottom: token.marginSM}}>
                <Input
                  value={publisher}
                  maxLength={32}
                  disabled={isUpgrade}
                  placeholder="组织或作者标识"
                  onChange={event => setPublisher(event.target.value)}
                />
              </Form.Item>
              <Flex align="flex-start" gap={token.marginMD} style={{marginBottom: token.marginSM}}>
                <CapabilityIconPicker
                  value={existing?.icon_key ?? null}
                  kind="plugin"
                  sourceType="plugin"
                  onChange={setIconSelection}
                  disabled={busy}
                  busy={busy}
                  label="图标"
                />
                <div style={{flex: 1, minWidth: 0}}>
                  <div style={{color: 'var(--mk-text-secondary)', fontSize: token.fontSizeSM,
                    marginBottom: token.marginXXS}}>
                    展示名称
                  </div>
                  <Input
                    aria-label="展示名称"
                    value={displayName}
                    maxLength={128}
                    placeholder="已按包内清单预填，可修订"
                    onChange={event => setDisplayName(event.target.value)}
                  />
                </div>
              </Flex>
              <Form.Item label="摘要" style={{marginBottom: token.marginSM}}>
                <Input.TextArea
                  value={summary}
                  rows={3}
                  maxLength={1000}
                  placeholder="一句话说明插件用途（可留空）"
                  onChange={event => setSummary(event.target.value)}
                />
              </Form.Item>
              <Form.Item label="能力类别" style={{marginBottom: 0}}>
                <CategorySelect kind="plugin" value={categoryCode} onChange={setCategoryCode} />
              </Form.Item>
            </Form>
            {error && (
              <Alert type="error" showIcon title={error} style={{marginTop: token.marginMD}} />
            )}
          </div>
        )
      )}
    </Modal>
  );
}