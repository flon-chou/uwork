// 编辑信息弹窗（§7.4：插件/技能/连接器三类共用）：仅改能力级 display_name/summary/category_code，
// 身份锚点（capability_id/kind/publisher/manifest）禁改（服务端强制，界面不提供入口）。

import {Alert, App, Form, Input, Modal, theme} from 'antd';
import {useEffect, useState} from 'react';
import {ApiRequestError} from '@/api/http';
import {capabilityErrorText, updateCapabilityInfo, type Capability} from '@/api/catalog';
import CategorySelect from '@/components/capability/CategorySelect';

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
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，UI-13）
  const [displayName, setDisplayName] = useState('');
  const [summary, setSummary] = useState('');
  const [categoryCode, setCategoryCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 打开时按能力现值回填（表单受控值恒为最新快照）
  useEffect(() => {
    if (open) {
      setDisplayName(capability.display_name);
      setSummary(capability.summary ?? '');
      setCategoryCode(capability.category_code ?? null);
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
      await updateCapabilityInfo(capability.capability_id, {
        display_name: displayName.trim(),
        summary,
        // 空串＝清除分类/摘要（null 会被服务端理解为未提供）
        category_code: categoryCode ?? '',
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

  return (
    <Modal
      title="编辑信息"
      open={open}
      width={520}
      destroyOnHidden
      confirmLoading={busy}
      onCancel={() => {
        if (!busy) onClose();
      }}
      onOk={submit}>
      <Form layout="vertical">
        <Form.Item label="名称" required style={{marginBottom: token.marginSM}}>
          <Input
            value={displayName}
            maxLength={128}
            placeholder="展示名称"
            onChange={event => setDisplayName(event.target.value)}
          />
        </Form.Item>
        <Form.Item label="摘要" style={{marginBottom: token.marginSM}}>
          <Input.TextArea
            value={summary}
            rows={3}
            maxLength={1000}
            placeholder="一句话说明能力用途（可留空）"
            onChange={event => setSummary(event.target.value)}
          />
        </Form.Item>
        <Form.Item label="能力类别" style={{marginBottom: 0}}>
          <CategorySelect kind={capability.kind} value={categoryCode} onChange={setCategoryCode} />
        </Form.Item>
        {error && (
          <Alert type="error" showIcon title={error} style={{marginTop: token.marginMD}} />
        )}
      </Form>
    </Modal>
  );
}