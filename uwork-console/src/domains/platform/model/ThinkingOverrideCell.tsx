import {Button, Select, Space, Typography} from 'antd';

// 平台五档 low/medium/high/xhigh/max（§9.9）：支持档位随快照存储，运营可覆盖、重新同步不冲掉；
// 默认档只在「模型配置」一处设置，这里只读展示生效值
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const LEVEL_OPTIONS = LEVELS.map(level => ({value: level, label: level}));

const SOURCE_TEXT: Record<string, string> = {
  operator: '运营维护',
  upstream: '上游同步',
  preset: '官方文档预置',
  unknown: '上游未提供',
};

export default function ThinkingOverrideCell({modelId, thinkingLevels, levelsSource, defaultLevel, hint,
  disabled, onSaveLevels, onFollowPreset}: {
  modelId: string; thinkingLevels: string[] | null; levelsSource: string | undefined;
  defaultLevel: string | null; hint: string | null;
  disabled: boolean;
  onSaveLevels: (levels: string[]) => Promise<boolean>;
  onFollowPreset: () => Promise<boolean>;
}) {
  // 区分未提供（null）与明确无档位（显式空数组）：前者未知，后者是已确认的无档位
  const explicitNone = Array.isArray(thinkingLevels) && thinkingLevels.length === 0;
  const override = levelsSource === 'operator';
  return <Space orientation="vertical" size={0} style={{width: '100%'}}>
    <Select<string[]> mode="multiple" size="small" aria-label={`支持档位 ${modelId}`} maxTagCount={2}
      placeholder={thinkingLevels === null ? '上游未提供' : explicitNone ? '明确无档位' : '跟随预置'}
      value={thinkingLevels ?? []} disabled={disabled} options={LEVEL_OPTIONS}
      onChange={levels => void onSaveLevels(levels)} style={{width: '100%'}} />
    <Space size={4} wrap>
      <Typography.Text type="secondary">
        {explicitNone ? '明确无档位' : SOURCE_TEXT[levelsSource ?? 'unknown'] ?? '上游未提供'}
        {' · 默认档 '}{defaultLevel ?? '—'}{'（模型配置）'}
      </Typography.Text>
      {override && <Button type="link" size="small" disabled={disabled}
        onClick={() => void onFollowPreset()}>跟随预置</Button>}
    </Space>
    {hint && <Typography.Text type="warning">{hint}</Typography.Text>}
  </Space>;
}
