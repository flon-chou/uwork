// MetricCard（console-ui.md §6）：概览指标卡——标签 + 数值（等宽字体）+ 可选图标/说明；点击钻取。

import {Card, Statistic, theme} from 'antd';
import {isValidElement, type ReactNode} from 'react';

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
  label: ReactNode;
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
      style={{height: '100%'}}
      hoverable={Boolean(onClick)}
      onClick={onClick}
      // 键盘可达（T10）：可点击卡声明 link 语义并支持 Enter/Space
      role={onClick ? 'link' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onClick();
              }
            })
          : undefined
      }
      styles={{body: {padding: token.paddingMD}}}>
      <Statistic
        title={label}
        // Statistic 的 value 仅接受 string/number；节点值经 valueRender 直通，避免被 String() 化
        value={typeof value === 'string' || typeof value === 'number' ? value : 0}
        valueRender={
          typeof value === 'string' || typeof value === 'number'
            ? undefined
            : () => (isValidElement(value) ? value : String(value ?? ''))
        }
        suffix={suffix}
        prefix={icon}
        loading={loading}
        styles={{content: {
          fontFamily: token.fontFamilyCode,
          fontWeight: emphasis ? token.fontWeightStrong : undefined,
          color: emphasis ? token.colorError : undefined,
          // 长值可换行，不撑破卡片（O5 同源约束）
          overflowWrap: 'anywhere',
          whiteSpace: 'normal',
        }}}
      />
      {hint && (
        <div style={{
          color: token.colorTextTertiary,
          fontSize: token.fontSizeSM,
          marginTop: token.marginXS,
          overflowWrap: 'anywhere',
          whiteSpace: 'normal',
        }}>
          {hint}
        </div>
      )}
    </Card>
  );
}
