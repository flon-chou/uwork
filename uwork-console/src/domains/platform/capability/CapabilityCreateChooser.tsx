import {ExclamationCircleOutlined, ImportOutlined, ShopOutlined, PlusOutlined, ApiOutlined} from '@ant-design/icons';
import {Button, List, Modal, Tooltip, Typography, theme} from 'antd';
import {useState} from 'react';
import type {CapabilityKind} from '@/api/catalog';
import CapabilityCreateModal from './CapabilityCreateModal';
import {capabilityMeta} from './capabilityMeta';
import ExternalMarketModal from './ExternalMarketModal';

/**
 * 新建方式分流（T10）：按 kind 展示可用入口——
 * 插件仅手动创建；技能增 SkillHub/魔搭目录；连接器增魔搭 MCP 广场与手动注册 MCP；
 * OpenAPI 连接器在内核适配完成前不渲染可点击入口（禁用态＋说明）。
 */
export type ExternalModalMode = 'skills-skillhub' | 'skills-modelscope' | 'modelscope-mcp' | 'manual-mcp';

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
  const meta = capabilityMeta(kind);
  const [createOpen, setCreateOpen] = useState(false);
  const [externalMode, setExternalMode] = useState<ExternalModalMode | null>(null);

  const closeExternal = () => {
    setExternalMode(null);
    onCreated();
    onClose();
  };

  const options = [
    {
      key: 'create',
      icon: <PlusOutlined />,
      title: `手动创建${meta.label}草稿`,
      description: '创建草稿后上传 zip 版本包',
      disabled: false,
      disabledReason: '',
      onClick: () => {
        onClose();
        setCreateOpen(true);
      },
    },
    ...(kind === 'skill'
      ? [
          {
            key: 'skillhub',
            icon: <ShopOutlined />,
            title: '从 SkillHub 目录同步',
            description: '搜索外部技能并逐项同步为草稿',
            disabled: false,
            disabledReason: '',
            onClick: () => setExternalMode('skills-skillhub'),
          },
          {
            key: 'modelscope',
            icon: <ShopOutlined />,
            title: '从魔搭目录同步',
            description: '搜索魔搭技能并逐项同步为草稿',
            disabled: false,
            disabledReason: '',
            onClick: () => setExternalMode('skills-modelscope'),
          },
        ]
      : []),
    ...(kind === 'connector'
      ? [
          {
            key: 'modelscope-mcp',
            icon: <ShopOutlined />,
            title: '从魔搭 MCP 广场导入',
            description: '仅 stdio 可导入；hosted-only 禁选',
            disabled: false,
            disabledReason: '',
            onClick: () => setExternalMode('modelscope-mcp'),
          },
          {
            key: 'manual-mcp',
            icon: <ApiOutlined />,
            title: '手动注册 MCP',
            description: 'stdio/http；只登记命令、URL 与密钥键名（key_ref）',
            disabled: false,
            disabledReason: '',
            onClick: () => setExternalMode('manual-mcp'),
          },
          {
            key: 'openapi',
            icon: <ImportOutlined />,
            title: '从 OpenAPI 创建',
            description: '内核适配完成前不开放',
            disabled: true,
            disabledReason: '内核当前仅支持 MCP stdio/http，适配完成后开放',
            onClick: () => undefined,
          },
        ]
      : []),
  ];

  return (
    <>
      <Modal
        open={open && externalMode === null}
        title={`${meta.createLabel}：选择方式`}
        footer={null}
        onCancel={onClose}
        destroyOnHidden>
        <List
          dataSource={options}
          renderItem={item => (
            <List.Item
              style={{paddingInline: 0}}
              actions={
                item.disabled
                  ? [<ExclamationCircleOutlined key="hint" style={{color: token.colorTextDisabled}} />]
                  : undefined
              }>
              <Tooltip title={item.disabled ? item.disabledReason : ''}>
                <Button
                  block
                  type="text"
                  disabled={item.disabled}
                  onClick={item.onClick}
                  style={{
                    height: 'auto',
                    paddingInline: 0,
                    textAlign: 'left',
                    justifyContent: 'flex-start',
                  }}
                  icon={item.icon}>
                  <Typography.Text strong={!item.disabled} type={item.disabled ? 'secondary' : undefined}>
                    {item.title}
                    <Typography.Text
                      type="secondary"
                      style={{marginLeft: token.marginSM, fontWeight: 'normal'}}>
                      {item.description}
                    </Typography.Text>
                  </Typography.Text>
                </Button>
              </Tooltip>
            </List.Item>
          )}
        />
      </Modal>
      <CapabilityCreateModal
        kind={kind}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          onCreated();
        }}
      />
      {externalMode !== null && (
        <ExternalMarketModal mode={externalMode} open onClose={closeExternal} />
      )}
    </>
  );
}
