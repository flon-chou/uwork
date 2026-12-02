import {
  ApiOutlined,
  CloudSyncOutlined,
  EditOutlined,
  ImportOutlined,
  StopOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {App, Button, Flex, Modal, theme} from 'antd';
import {useState, type ReactNode} from 'react';
import {useNavigate} from 'react-router';
import {ApiRequestError} from '@/api/http';
import {
  capabilityErrorText,
  createSkillDraft,
  updateCapabilityInfo,
  type CapabilityKind,
} from '@/api/catalog';
import CapabilityIconPicker from '@/components/capability/CapabilityIconPicker';
import MarketChip from '@/components/market/MarketChip';
import {useThemeMode} from '@/theme/ThemeProvider';
import {capabilityMeta} from './capabilityMeta';
import ExternalMarketModal from './ExternalMarketModal';
import PluginUploadModal from './PluginUploadModal';
import SkillImportModal from './SkillImportModal';
import '@/theme/market.css';

/**
 * 新建方式分流（§7.4）：2x2 市场配方卡网格；disabled 卡渲染「暂不可用」并拦截点击。
 * 插件＝上传 zip/目录（两阶段上传弹窗）；技能＝从空白创建（建草稿后进在线编辑器）/
 * 导入已有 Skill（zip 或单 SKILL.md）＋两个目录同步；连接器＝OpenAPI（禁用）/注册 MCP/
 * 魔搭导入/SkillHub 导入（上游缺连接配置字段，禁用）。
 * 版式（2026-12-02 L-B）：市场 recipe 弹窗表面＋mk-card 选择卡＋底部操作条右对齐。
 */
export type ExternalModalMode = 'skills-skillhub' | 'skills-modelscope' | 'modelscope-mcp' | 'manual-mcp';

/** 技能在线编辑器路由（§7.4）。 */
function skillEditorPath(capabilityId: string): string {
  return `/ops/capability-market/skills/${capabilityId}/edit`;
}

interface ChooserOption {
  key: string;
  icon: ReactNode;
  title: string;
  description: string;
  disabled?: boolean;
  disabledReason?: string;
  onClick: () => void;
}

export default function CapabilityCreateChooser({
  kind,
  open,
  onClose,
  onCreated,
}: {
  kind: CapabilityKind;
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const {token} = theme.useToken();
  const {resolved} = useThemeMode();
  const {message} = App.useApp();
  const navigate = useNavigate();
  const meta = capabilityMeta(kind);
  const [pluginOpen, setPluginOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [externalMode, setExternalMode] = useState<ExternalModalMode | null>(null);
  const [creatingBlank, setCreatingBlank] = useState(false);
  const [iconKey, setIconKey] = useState<string | null>(null);

  const closeExternal = () => {
    setExternalMode(null);
    onCreated();
    onClose();
  };

  const openPluginUpload = () => {
    onClose();
    setPluginOpen(true);
  };

  /** 从空白创建：先建草稿工作区，再跳在线编辑器。 */
  const createBlank = async () => {
    if (creatingBlank) return;
    setCreatingBlank(true);
    try {
      const created = await createSkillDraft({});
      // 图标（D4/D5）：创建成功后经编辑信息端点写入；失败不阻断进入编辑器
      if (iconKey) {
        try {
          await updateCapabilityInfo(created.capability_id, {
            display_name: created.display_name,
            summary: created.summary ?? '',
            category_code: created.category_code ?? '',
            icon_key: iconKey,
          });
        } catch (cause) {
          message.warning(
            `技能草稿已创建，但图标写入失败：${cause instanceof ApiRequestError
              ? capabilityErrorText(cause.problem.code, cause.problem.detail)
              : '请稍后重试'}`,
          );
        }
        setIconKey(null);
      }
      onClose();
      navigate(skillEditorPath(created.capability_id));
    } catch (cause) {
      message.error(
        cause instanceof ApiRequestError
          ? capabilityErrorText(cause.problem.code, cause.problem.detail)
          : '创建草稿失败，请稍后重试',
      );
    } finally {
      setCreatingBlank(false);
    }
  };

  const openImport = () => {
    onClose();
    setImportOpen(true);
  };

  const options: ChooserOption[] = kind === 'plugin'
    ? [
        {
          key: 'plugin-upload',
          icon: <UploadOutlined />,
          title: '上传 zip 制品或选择目录',
          description: '解析校验后存为草稿',
          onClick: openPluginUpload,
        },
      ]
    : kind === 'skill'
      ? [
          {
            key: 'blank',
            icon: <EditOutlined />,
            title: '从空白创建',
            description: '创建草稿后在在线编辑器填写 SKILL.md',
            onClick: () => void createBlank(),
          },
          {
            key: 'import',
            icon: <ImportOutlined />,
            title: '导入已有 Skill',
            description: '上传 zip 包或单个 SKILL.md 文件，解析校验后存为草稿',
            onClick: openImport,
          },
          {
            key: 'skillhub',
            icon: <CloudSyncOutlined />,
            title: 'SkillHub 同步',
            description: '搜索 SkillHub 技能并逐项同步为草稿',
            onClick: () => setExternalMode('skills-skillhub'),
          },
          {
            key: 'modelscope',
            icon: <CloudSyncOutlined />,
            title: '魔搭同步',
            description: '搜索魔搭技能并逐项同步为草稿',
            onClick: () => setExternalMode('skills-modelscope'),
          },
        ]
      : [
          {
            key: 'openapi',
            icon: <ImportOutlined />,
            title: 'OpenAPI 导入',
            description: '粘贴 OpenAPI 文档，生成连接配置',
            disabled: true,
            disabledReason: '内核当前仅支持 MCP stdio/http，适配完成后开放',
            onClick: () => undefined,
          },
          {
            key: 'manual-mcp',
            icon: <ApiOutlined />,
            title: '注册 MCP',
            description: 'stdio/http；只登记命令、URL 与密钥键名',
            onClick: () => setExternalMode('manual-mcp'),
          },
          {
            key: 'modelscope-mcp',
            icon: <CloudSyncOutlined />,
            title: '从魔搭导入',
            description: '搜索魔搭 MCP 广场，仅 stdio 连接可导入',
            onClick: () => setExternalMode('modelscope-mcp'),
          },
          {
            key: 'skillhub-connector',
            icon: <StopOutlined />,
            title: '从 SkillHub 导入',
            description: '上游目录已就绪，缺连接配置字段',
            disabled: true,
            disabledReason: '上游目录已就绪，缺连接配置字段，暂不可用',
            onClick: () => undefined,
          },
        ];

  return (
    <>
      <Modal
        open={open && externalMode === null}
        title={`${meta.createLabel}：选择方式`}
        footer={(
          <Flex justify="flex-end">
            <Button onClick={onClose}>取消</Button>
          </Flex>
        )}
        onCancel={onClose}
        destroyOnHidden
        width={560}
        centered
        modalRender={node => <div data-mk-theme={resolved}>{node}</div>}
        styles={{
          container: {
            background: 'var(--mk-bg-elevated)',
            border: '1px solid var(--mk-border-default)',
            boxShadow: token.boxShadowSecondary,
          },
        }}>
        {kind === 'skill' && (
          <div style={{marginBottom: token.marginMD}}>
            <div style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM,
              marginBottom: token.marginXS}}>
              新技能图标（可选；从空白创建时应用）
            </div>
            <CapabilityIconPicker
              value={iconKey}
              kind="skill"
              onChange={setIconKey}
              disabled={creatingBlank}
            />
          </div>
        )}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: options.length > 1 ? '1fr 1fr' : '1fr',
            gap: token.marginMD,
          }}>
          {options.map(option => (
            <button
              key={option.key}
              type="button"
              className="mk-card"
              disabled={option.disabled}
              onClick={option.onClick}
              style={{
                textAlign: 'start',
                font: 'inherit',
                color: 'inherit',
                cursor: option.disabled ? 'not-allowed' : 'pointer',
                opacity: option.disabled ? 0.45 : 1,
              }}>
              <Flex align="center" gap={token.marginXS} wrap>
                <span className="mk-icon-tile" aria-hidden="true">{option.icon}</span>
                <span
                  style={{
                    color: 'var(--mk-text-primary)',
                    fontSize: token.fontSize,
                    fontWeight: token.fontWeightStrong,
                  }}>
                  {option.title}
                </span>
                {option.disabled && <MarketChip tone="muted">暂不可用</MarketChip>}
              </Flex>
              <span className="mk-card-desc">{option.description}</span>
              {option.disabled && option.disabledReason && (
                <span style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>
                  {option.disabledReason}
                </span>
              )}
            </button>
          ))}
        </div>
      </Modal>
      <PluginUploadModal
        open={pluginOpen}
        onClose={() => setPluginOpen(false)}
        onUploaded={() => {
          setPluginOpen(false);
          onCreated();
        }}
      />
      <SkillImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={capabilityId => {
          setImportOpen(false);
          onCreated();
          navigate(skillEditorPath(capabilityId));
        }}
      />
      {externalMode !== null && (
        <ExternalMarketModal mode={externalMode} open onClose={closeExternal} />
      )}
    </>
  );
}