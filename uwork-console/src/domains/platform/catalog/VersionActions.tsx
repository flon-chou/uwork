// 版本/能力操作（US-PLT-03 界面）：发布/退役/下架/回滚，全部走 ConfirmChange（二次确认＋影响面）。

import {App, Button, Flex, Tooltip, theme} from 'antd';
import {useState} from 'react';
import {
  Capability,
  CapabilityVersion,
  deleteCapability,
  publishVersion,
  retireCapability,
  retireVersion,
} from '@/api/catalog';
import ConfirmChange from '@/components/ConfirmChange';
import {capabilityMeta} from '../capability/capabilityMeta';

/** 单版本操作：发布（draft/retired→published）／退役。 */
export function VersionActions({
  capability,
  version,
  onChanged,
}: {
  capability: Capability;
  version: CapabilityVersion;
  onChanged: () => void;
}) {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const {token} = theme.useToken();
  const meta = capabilityMeta(capability.kind);
  const retired = capability.status === 'retired';
  const [confirming, setConfirming] = useState<'publish' | 'retire' | null>(null);
  const [busy, setBusy] = useState(false);

  const execute = async (action: 'publish' | 'retire') => {
    setBusy(true);
    try {
      if (action === 'publish') {
        await publishVersion(capability.capability_id, version.version);
        message.success(`版本 ${version.version} 已发布（市场即时可见）`);
      } else {
        await retireVersion(capability.capability_id, version.version);
        message.success(`版本 ${version.version} 已退役（市场不再返回）`);
      }
      setConfirming(null);
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {version.status !== 'published' && (
        retired ? (
          <Tooltip title={`该${meta.label}已下架，不能发布草稿`}>
            <span>
              <Button type="link" size="small" disabled>发布</Button>
            </span>
          </Tooltip>
        ) : (
          <Button type="link" size="small" onClick={() => setConfirming('publish')}>发布</Button>
        )
      )}
      {version.status === 'published' && (
        <Button type="link" size="small" onClick={() => setConfirming('retire')}>退役</Button>
      )}
      <ConfirmChange
        open={confirming === 'publish'}
        title={`发布版本 ${version.version}`}
        diffRows={[{field: '版本状态', before: version.status, after: 'published'}]}
        impact={[
          '发布后市场可见、客户端可安装该版本',
          '同版本重复发布将被拒绝（版本不可变）',
        ]}
        onConfirm={() => execute('publish')}
        onCancel={() => setConfirming(null)}
      />
      <ConfirmChange
        open={confirming === 'retire'}
        title={`退役版本 ${version.version}`}
        diffRows={[{field: '版本状态', before: 'published', after: 'retired'}]}
        impact={[
          '市场不再返回该版本，新安装不可用',
          '已安装用户不再收到该版本更新',
          '不删除制品文件与版本记录（审计需要）',
        ]}
        onConfirm={() => execute('retire')}
        onCancel={() => setConfirming(null)}
      />
      {busy && <span style={{marginLeft: token.marginXS}}>处理中…</span>}
    </>
  );
}

/**
 * 能力删除（§3.17 D3 界面半边）：入口＝卡片「···」/详情抽屉，ConfirmChange 展示影响面；
 * 纯草稿或已下架可删，含 published 版本须先下架（入口禁用并说明原因）。
 * 不触碰客户端已安装实体；失败经 ConfirmChange 统一脱敏提示（UI-9，不静默）。
 */
export function CapabilityDeleteDialog({
  capability,
  open,
  onClose,
  onChanged,
}: {
  capability: Capability;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const {message} = App.useApp();
  const versions = capability.versions ?? [];
  const draftCount = versions.filter(v => v.status === 'draft').length;
  const publishedCount = versions.filter(v => v.status === 'published').length;

  const remove = async () => {
    const result = await deleteCapability(capability.capability_id);
    const suffix = result.warnings?.length ? `（${result.warnings.length} 项清理警告）` : '';
    message.success(`能力已删除（即时生效）${suffix}`);
    onClose();
    onChanged();
  };

  return (
    <ConfirmChange
      open={open}
      title={`删除能力 ${capability.display_name}`}
      diffRows={[
          {field: '能力状态', before: capability.status, after: '已删除'},
          {field: '版本记录', before: versions.length, after: 0},
        ]}
        impact={[
          '删除后不可恢复：能力行、全部版本记录与制品文件一并清除（审计事件保留）',
          draftCount > 0 ? `草稿工作区（含 ${draftCount} 个草稿版本）一并清除` : '无草稿版本',
          publishedCount > 0
            ? `含 ${publishedCount} 个已发布版本：删除后市场不再返回该能力`
            : '不含已发布版本',
          '已安装该能力的客户端不受影响（设备级安装独立，卸载走客户端）',
          '云端启用偏好中的该 ID 由客户端读取时按未安装/已失效收敛',
        ]}
      confirmText="确认删除"
      onConfirm={remove}
      onCancel={onClose}
    />
  );
}

/** 删除入口（详情抽屉等常驻按钮形态）：按钮＋二次确认弹层。 */
export function CapabilityDeleteAction({
  capability,
  onChanged,
  size = 'small',
}: {
  capability: Capability;
  onChanged: () => void;
  size?: 'small' | 'middle';
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="link" size={size} danger onClick={() => setOpen(true)}>
        删除
      </Button>
      <CapabilityDeleteDialog
        capability={capability}
        open={open}
        onClose={() => setOpen(false)}
        onChanged={onChanged}
      />
    </>
  );
}

/** 能力级操作：下架（整能力 retired）／回滚（当前 published 置退役＋指定已退役版本复置发布，P-11 纯状态机）。 */
export function CapabilityActions({
  capability,
  onChanged,
}: {
  capability: Capability;
  onChanged: () => void;
}) {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const {token} = theme.useToken();
  const [confirming, setConfirming] = useState<'retire' | 'rollback' | null>(null);
  const versions = capability.versions ?? [];
  const currentPublished = versions.find(v => v.status === 'published');
  // 回滚目标＝最近一个已退役的已发布过版本（published_at 存在）
  const rollbackTarget = versions
    .filter(v => v.status === 'retired' && v.published_at)
    .sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? ''))[0];

  const retire = async () => {
    await retireCapability(capability.capability_id);
    message.success('能力已下架（市场即时不可见）');
    setConfirming(null);
    onChanged();
  };

  const rollback = async () => {
    if (!currentPublished || !rollbackTarget) {
      return;
    }
    await retireVersion(capability.capability_id, currentPublished.version);
    await publishVersion(capability.capability_id, rollbackTarget.version);
    message.success(`已回滚到 ${rollbackTarget.version}（市场即时生效，版本内容未变）`);
    setConfirming(null);
    onChanged();
  };

  return (
    <>
      <Flex gap={token.marginXS}>
        {capability.status === 'published' && (
          <Button type="link" size="small" danger onClick={() => setConfirming('retire')}>下架</Button>
        )}
        {currentPublished && rollbackTarget && (
          <Button type="link" size="small" onClick={() => setConfirming('rollback')}>
            回滚到 {rollbackTarget.version}
          </Button>
        )}
      </Flex>
      <ConfirmChange
        open={confirming === 'retire'}
        title={`下架能力 ${capability.display_name}`}
        diffRows={[{field: '能力状态', before: capability.status, after: 'retired'}]}
        impact={[
          '市场不再返回该能力，新安装不可用',
          '已安装用户不再收到更新',
          '不删除制品文件与版本记录（审计需要）',
        ]}
        onConfirm={retire}
        onCancel={() => setConfirming(null)}
      />
      <ConfirmChange
        open={confirming === 'rollback'}
        title={`回滚到版本 ${rollbackTarget?.version ?? ''}`}
        diffRows={[
          {field: '在发布版本', before: currentPublished?.version, after: rollbackTarget?.version},
        ]}
        impact={[
          '当前在发布版本置退役，目标已退役版本复置发布',
          '纯状态机操作，不修改任何版本内容（sha256 不变）',
          '不删除制品文件与版本记录（审计需要）',
        ]}
        onConfirm={rollback}
        onCancel={() => setConfirming(null)}
      />
    </>
  );
}
