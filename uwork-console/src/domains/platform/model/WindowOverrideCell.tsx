import {InputNumber, Space, Typography} from 'antd';
import {useEffect, useState} from 'react';

export default function WindowOverrideCell({label, value, source, disabled, onSave}: {
  label: string; value: number | null; source: string | undefined; disabled: boolean;
  onSave: (value: number | null) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value, source]);
  const commit = async () => {
    if (draft === value) return;
    if (draft !== null && (!Number.isSafeInteger(draft) || draft <= 0)) {
      setDraft(value);
      return;
    }
    if (!await onSave(draft)) setDraft(value);
  };
  return <Space orientation="vertical" size={0} style={{width: '100%'}}>
    <InputNumber aria-label={label} value={draft} min={1} precision={0} disabled={disabled}
      placeholder="未提供" onChange={next => setDraft(next)} onBlur={() => void commit()}
      onPressEnter={event => event.currentTarget.blur()} style={{width: '100%'}} />
    <Typography.Text type="secondary">{source === 'operator' ? '运营维护' : source === 'upstream' ? '上游同步' : '上游未提供'}</Typography.Text>
  </Space>;
}
