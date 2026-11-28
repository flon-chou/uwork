// MetricCard（console-ui.md §6）：概览指标卡——标签 + 数值（等宽字体）+ 可选图标/说明；点击钻取。

import {Card, Statistic, theme} from 'antd';
import type {ReactNode} from 'react';

export default function MetricCard({
  label,
  value,
  suffix,
  icon,
  hint,
  loading,
  onClick,
  emphasis = false,
}: {
  label: string;
  value: ReactNode;
  suffix?: string;
  icon?: ReactNode;
  hint?: string;
  loading?: boolean;
  onClick?: () => void;
  emphasis?: boolean;
}) {
  const {token} = theme.useToken();
  return (
    <Card
      className={emphasis ? 'uw-metric-card-emphasis' : undefined}
      hoverable={Boolean(onClick)}
      onClick={onClick}
      styles={{body: {padding: token.paddingMD}}}>
      <Statistic
        title={label}
        value={typeof value === 'string' || typeof value === 'number' ? value : String(value)}
        suffix={suffix}
        prefix={icon}
        loading={loading}
        styles={{content: {
          fontFamily: token.fontFamilyCode,
          fontWeight: emphasis ? token.fontWeightStrong : undefined,
          color: emphasis ? token.colorError : undefined,
        }}}
      />
      {hint && (
        <div style={{color: token.colorTextTertiary, fontSize: token.fontSizeSM, marginTop: token.marginXS}}>
          {hint}
        </div>
      )}
    </Card>
  );
}
