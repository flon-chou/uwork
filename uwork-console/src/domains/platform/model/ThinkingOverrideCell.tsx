import {WarningOutlined} from '@ant-design/icons';
import {Button, Select, Space, Tooltip, Typography, theme} from 'antd';
import {THINKING_LEVEL_OPTIONS, thinkingLevelLabel} from './thinkingLevels';

// 平台五档 low/medium/high/xhigh/max（§9.9）：支持档位随快照存储，运营可覆盖、重新同步不冲掉；
// 默认档只在「模型配置」一处设置，这里只读展示生效值
const LEVEL_OPTIONS = THINKING_LEVEL_OPTIONS.map(option => ({value: option.value, label: option.label}));

const SOURCE_TEXT: Record<string, string> = {
  operator: '运营维护',
  upstream: '上游同步',
  preset: '官方预置',
  unknown: '上游未提供',
};

export default function ThinkingOverrideCell({modelId, value, levelsSource, defaultLevel, hint,
  dirty, disabled, onChange, onFollowPreset}: {
  modelId: string; value: string[] | null; levelsSource: string | undefined;
  defaultLevel: string | null; hint: string | null;
  dirty: boolean; disabled: boolean;
  onChange: (levels: string[]) => void;
  onFollowPreset: () => void;
}) {
  const {token} = theme.useToken();
  // 区分未提供（null）与明确无档位（显式空数组）：前者未知，后者是已确认的无档位
  const explicitNone = Array.isArray(value) && value.length === 0;
  const override = levelsSource === 'operator';
  return <Space orientation="vertical" size={0} style={{width: '100%'}}>
    <Select<string[]> mode="multiple" size="small" aria-label={`支持档位 ${modelId}`} maxTagCount={2}
      placeholder={value === null ? '上游未提供' : explicitNone ? '明确无档位' : '跟随预置'}
      value={value ?? []} disabled={disabled} options={LEVEL_OPTIONS}
      onChange={levels => onChange(levels)} style={{width: '100%'}} />
    <Space size={4} wrap>
      <Typography.Text type={dirty ? 'warning' : 'secondary'} style={{fontSize: token.fontSizeSM}}>
        {dirty && '待保存 · '}
        {explicitNone ? '明确无档位' : SOURCE_TEXT[levelsSource ?? 'unknown'] ?? '上游未提供'}
        {' · 默认档 '}{thinkingLevelLabel(defaultLevel)}
      </Typography.Text>
      {hint && (
        <Tooltip title={hint}>
          <WarningOutlined aria-label={`档位提示 ${modelId}`} style={{fontSize: token.fontSizeSM, color: 'var(--ant-color-warning)'}} />
        </Tooltip>
      )}
      {override && <Button type="link" size="small" style={{padding: 0, height: 'auto', fontSize: token.fontSizeSM}} disabled={disabled}
        onClick={onFollowPreset}>跟随预置</Button>}
    </Space>
  </Space>;
}
