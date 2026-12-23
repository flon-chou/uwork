import {InputNumber, Space, Typography, theme} from 'antd';

export default function WindowOverrideCell({label, value, source, dirty, disabled, placeholder = '未提供', emptyText = '上游未提供', onChange}: {
  label: string; value: number | null; source: string | undefined; dirty: boolean; disabled: boolean;
  placeholder?: string; emptyText?: string;
  onChange: (value: number | null) => void;
}) {
  const {token} = theme.useToken();
  return <Space orientation="vertical" size={0} style={{width: '100%'}}>
    <InputNumber aria-label={label} value={value} min={1} precision={0} size="small" disabled={disabled}
      placeholder={placeholder} onChange={next => onChange(typeof next === 'number' ? next : null)}
      style={{width: '100%'}} />
    <Typography.Text type={dirty ? 'warning' : 'secondary'} style={{fontSize: token.fontSizeSM}}>
      {dirty ? '待保存' : source === 'operator' ? '运营维护' : source === 'upstream' ? '上游同步' : emptyText}
    </Typography.Text>
  </Space>;
}
