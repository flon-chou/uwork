// 编辑信息弹窗（§7.4：插件/技能/连接器三类共用）：运营面仅改 display_name/summary(覆盖)/category_code/icon_key，
// 声明名 name、身份锚点（capability_id/kind/publisher/manifest）与派生 summary 禁改（服务端强制，界面只读）。
// 版式（2026-12-04 R5）：图标左上、只读身份「名称」（V38 显示声明名 name）与「展示名称」同排、「描述」在下、
// 能力类别同表单；图标保存时才注册（R4），与字段同一次保存提交。
// 版式（2026-12-04 T3-3）：市场 recipe 弹窗表面＋组标题＋间距（无内层分区卡）＋底部操作条右对齐。
// 描述覆盖（V38）：预填有效 summary；存在运营覆盖（summary_override!=null）时提供「恢复自动描述」
// （提交空串清覆盖恢复派生值）。

import {Alert, App, Button, Flex, Form, Input, Modal, theme} from 'antd';
import {useEffect, useState, type ReactNode} from 'react';
import {ApiRequestError} from '@/api/http';
import {capabilityErrorText, updateCapabilityInfo, type Capability} from '@/api/catalog';
import CapabilityIconPicker, {
  EMPTY_ICON_SELECTION,
  resolveIconSelection,
  type CapabilityIconSelection,
} from '@/components/capability/CapabilityIconPicker';
import CategorySelect from '@/components/capability/CategorySelect';
import {useThemeMode} from '@/theme/ThemeProvider';
import '@/theme/market.css';

export default function EditInfoModal({
  capability,
  open,
  onClose,
  onSaved,
}: {
  capability: Capability;
  open: boolean;
  onClose: () => void;
  /** 保存成功（调用方刷新列表/详情） */
  onSaved: () => void;
}) {
  const {token} = theme.useToken();
  const {resolved} = useThemeMode();
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，UI-13）
  const [displayName, setDisplayName] = useState('');
  const [summary, setSummary] = useState('');
  const [categoryCode, setCategoryCode] = useState<string | null>(null);
  const [iconSelection, setIconSelection] =
    useState<CapabilityIconSelection>(EMPTY_ICON_SELECTION);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 打开时按能力现值回填（表单受控值恒为最新快照）
  // 仅跟原始字段变化重置，避免父级重建 capability 对象引用时覆盖正在编辑的表单
  useEffect(() => {
    if (open) {
      setDisplayName(capability.display_name);
      setSummary(capability.summary ?? '');
      setCategoryCode(capability.category_code ?? null);
      setIconSelection(EMPTY_ICON_SELECTION);
      setError(null);
    }
  }, [
    open,
    capability.capability_id,
    capability.display_name,
    capability.summary,
    capability.summary_override,
    capability.category_code,
    capability.icon_key,
  ]);

  const submit = async () => {
    if (!displayName.trim()) {
      message.warning('展示名称不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // R4：保存时才注册新图标（取消不改动资产）；上传失败停留表单并可见
      const iconKey = await resolveIconSelection(
        capability.icon_key ?? null, iconSelection);
      // 描述覆盖（V38）：仅当运营改动了描述才写覆盖；未改动时回传既有覆盖（无覆盖留空），
      // 避免把派生描述误写成 summary_override 而冻结自动刷新（基线两边 trim 比较）。
      const baseline = (capability.summary ?? '').trim();
      const summaryPayload = summary.trim() === baseline
        ? (capability.summary_override ?? '')
        : summary;
      await updateCapabilityInfo(capability.capability_id, {
        display_name: displayName.trim(),
        summary: summaryPayload,
        // 空串＝清除分类/描述覆盖（恢复自动派生）
        category_code: categoryCode ?? '',
        // D5：图标随编辑信息保存（携带空串＝清除；服务端校验须命中本地注册表）
        icon_key: iconKey ?? '',
      });
      message.success('能力信息已更新（即时生效）');
      onSaved();
      onClose();
    } catch (e) {
      setError(
        e instanceof ApiRequestError
          ? capabilityErrorText(e.problem.code, e.problem.detail)
          : '保存失败，请稍后重试',
      );
    } finally {
      setBusy(false);
    }
  };

  const footer: ReactNode = (
    <Flex justify="flex-end" gap={token.marginSM}>
      <Button onClick={onClose} disabled={busy}>取消</Button>
      <Button type="primary" loading={busy} onClick={() => void submit()}>保存</Button>
    </Flex>
  );

  return (
    <Modal
      title="编辑信息"
      open={open}
      width={520}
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
      }}
      onCancel={() => {
        if (!busy) onClose();
      }}>
      <Form layout="vertical">
        <section style={{marginBottom: token.marginMD}}>
          <div style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>基本信息</div>
          <Flex align="flex-start" gap={token.marginMD} style={{marginTop: token.marginSM}}>
            <CapabilityIconPicker
              value={capability.icon_key ?? null}
              kind={capability.kind}
              sourceType={capability.source_type}
              onChange={setIconSelection}
              disabled={busy}
              busy={busy}
            />
            <Flex vertical gap={token.marginSM} style={{flex: 1, minWidth: 0}}>
              <Form.Item label="名称" style={{marginBottom: 0}}>
                <Input
                  value={capability.name}
                  disabled
                  aria-label="名称（声明名，不可修改）"
                />
              </Form.Item>
              <Form.Item label="展示名称" required style={{marginBottom: 0}}>
                <Input
                  value={displayName}
                  maxLength={128}
                  placeholder="展示名称"
                  aria-label="展示名称"
                  onChange={event => setDisplayName(event.target.value)}
                />
              </Form.Item>
            </Flex>
          </Flex>
          <Form.Item
            label="描述"
            style={{marginTop: token.marginMD, marginBottom: 0}}
            extra={capability.summary_override != null && summary !== '' ? (
              <Button
                type="link"
                size="small"
                style={{padding: 0}}
                onClick={() => setSummary('')}>
                恢复自动描述
              </Button>
            ) : undefined}>
            <Input.TextArea
              value={summary}
              rows={3}
              maxLength={1000}
              aria-label="描述"
              placeholder="清空后恢复自动描述"
              onChange={event => setSummary(event.target.value)}
            />
          </Form.Item>
        </section>
        <section>
          <div style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>分类</div>
          <Form.Item label="能力类别" style={{marginTop: token.marginSM, marginBottom: 0}}>
            <CategorySelect kind={capability.kind} value={categoryCode} onChange={setCategoryCode} />
          </Form.Item>
        </section>
        {error && (
          <Alert type="error" showIcon title={error} style={{marginTop: token.marginMD}} />
        )}
      </Form>
    </Modal>
  );
}