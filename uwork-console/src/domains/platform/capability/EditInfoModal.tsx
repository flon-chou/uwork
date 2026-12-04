// 编辑信息弹窗（§7.4：插件/技能/连接器三类共用）：仅改能力级 display_name/summary/category_code/icon_key，
// 身份锚点（capability_id/kind/publisher/manifest）禁改（服务端强制，界面不提供入口）。
// 版式（2026-12-04 R5）：图标左上、只读身份「名称」与「展示名称」同排、「描述」在下、能力类别同表单；
// 图标保存时才注册（R4），与字段同一次保存提交。
// 版式（2026-12-02 L-B）：市场 recipe 弹窗表面＋分区卡＋底部操作条右对齐。

import {Alert, App, Button, Flex, Form, Input, Modal, theme, type GlobalToken} from 'antd';
import {useEffect, useState, type CSSProperties, type ReactNode} from 'react';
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
  useEffect(() => {
    if (open) {
      setDisplayName(capability.display_name);
      setSummary(capability.summary ?? '');
      setCategoryCode(capability.category_code ?? null);
      setIconSelection(EMPTY_ICON_SELECTION);
      setError(null);
    }
  }, [open, capability]);

  const submit = async () => {
    if (!displayName.trim()) {
      message.warning('名称不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // R4：保存时才注册新图标（取消不改动资产）；上传失败停留表单并可见
      const iconKey = await resolveIconSelection(
        capability.icon_key ?? null, iconSelection);
      await updateCapabilityInfo(capability.capability_id, {
        display_name: displayName.trim(),
        summary,
        // 空串＝清除分类/摘要（null 会被服务端理解为未提供）
        category_code: categoryCode ?? '',
        // D5：图标随编辑信息保存（携带空串＝清除；服务端校验须命中本地注册表）
        icon_key: iconKey ?? '',
      });
      message.success('能力信息已更新');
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
        <section style={sectionCard(token)}>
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
                  value={capability.capability_id}
                  disabled
                  aria-label="名称（身份，不可修改）"
                />
              </Form.Item>
              <Form.Item label="展示名称" required style={{marginBottom: 0}}>
                <Input
                  value={displayName}
                  maxLength={128}
                  placeholder="展示名称"
                  onChange={event => setDisplayName(event.target.value)}
                />
              </Form.Item>
            </Flex>
          </Flex>
          <Form.Item label="描述" style={{marginTop: token.marginMD, marginBottom: 0}}>
            <Input.TextArea
              value={summary}
              rows={3}
              maxLength={1000}
              placeholder="一句话说明能力用途（可留空）"
              onChange={event => setSummary(event.target.value)}
            />
          </Form.Item>
        </section>
        <section style={{...sectionCard(token), marginBottom: 0}}>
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