import {PlusOutlined} from '@ant-design/icons';
import {Tooltip} from 'antd';
import type {Capability, CapabilityKind, CapabilityVersion} from '@/api/catalog';
import MarketChip from '@/components/market/MarketChip';
import CapabilityIcon from '@/components/CapabilityIcon';
import StatusTag from '@/components/StatusTag';
import {
  capabilityIconBinding,
  capabilityMeta,
  capabilitySourceLabel,
  latestCapabilityVersion,
} from './capabilityMeta';

function metaLine(capability: Capability, latest: CapabilityVersion | undefined) {
  if (!latest) {
    return `${capability.publisher} · 未上传制品`;
  }
  return `${capability.publisher} · 制品 ${latest.archive_sha256.slice(0, 8)} · v${latest.version}`;
}

/**
 * 能力卡（§7.4 五段）：图标砖（36×36 品牌淡底＋首字/资产）→ 标题（13.5px 单行省略）
 * → 标签行（类型/来源/状态/vX/需授权）→ 两行摘要 → 底部元信息（发布者·sha·版本）。
 * 整卡唯一动作＝打开详情抽屉；编辑/上传/发布/下架/删除/刷新统一收口在抽屉操作条。
 * 健康度、算子数与 URL 无后端数据不虚构，省略。
 */
export function CapabilityCard({
  capability,
  onOpen,
}: {
  capability: Capability;
  onOpen: (capability: Capability) => void;
}) {
  const meta = capabilityMeta(capability.kind);
  const latest = latestCapabilityVersion(capability);
  const sourceLabel = capabilitySourceLabel(capability.source_type);
  const requiresCredential =
    capability.kind === 'connector' && capability.requires_credential === true;
  const open = () => onOpen(capability);
  return (
    <article
      className="mk-card"
      data-kind={capability.kind}
      role="button"
      tabIndex={0}
      aria-label={`查看${meta.label}详情：${capability.display_name}`}
      onClick={open}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      }}>
      <div className="mk-card-head">
        {/* 图标单源（§3.17/UI-15）：能力级 icon_key → 版本 icon_key → 品牌 → 类型默认 */}
        <CapabilityIcon
          {...capabilityIconBinding(capability)}
          size={36}
          className="mk-icon-tile"
        />
        <div className="mk-card-headmain">
          <span className="mk-card-title" title={capability.display_name}>
            {capability.display_name}
          </span>
          <div className="mk-card-chips">
            <MarketChip tone="primary">{meta.label}</MarketChip>
            <MarketChip tone="neutral">{sourceLabel}</MarketChip>
            <StatusTag status={capability.status} />
            {latest && <MarketChip tone="muted">v{latest.version}</MarketChip>}
            {requiresCredential && (
              <Tooltip title="该连接器安装后需在客户端授权密钥">
                <MarketChip tone="warning">需授权</MarketChip>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
      <p className="mk-card-desc" title={capability.summary ?? undefined}>
        {capability.summary ?? '暂无摘要'}
      </p>
      <div className="mk-card-foot">
        <span className="mk-card-meta">
          {latest ? (
            <Tooltip title={`制品 SHA-256：${latest.archive_sha256}`}>
              {metaLine(capability, latest)}
            </Tooltip>
          ) : metaLine(capability, latest)}
        </span>
      </div>
    </article>
  );
}

/** 新建入口：虚线卡占一格（居中图标＋标题＋说明），三 Tab 同规范。 */
export function CapabilityNewCard({kind, onClick}: {kind: CapabilityKind; onClick: () => void}) {
  const meta = capabilityMeta(kind);
  const hint = kind === 'connector'
    ? '导入 OpenAPI、注册 MCP 或从魔搭导入'
    : '上传 zip 制品或选择目录，解析校验后存为草稿';
  return (
    <button
      type="button"
      className="mk-new-card"
      onClick={onClick}
      aria-label={`${meta.createLabel}：${hint}`}>
      <span className="mk-new-card-icon" aria-hidden="true"><PlusOutlined /></span>
      <span className="mk-new-card-title">{meta.createLabel}</span>
      <span className="mk-new-card-hint">{hint}</span>
    </button>
  );
}
