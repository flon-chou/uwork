import {createContext, useContext} from 'react';
import {createPortal} from 'react-dom';
import {Button, Space, Typography, theme} from 'antd';

/** 系统设置分节页脚挂载点：分节外壳把它置于滚动区外、贴视口底边，保存条渲染进去后不再遮挡内容。 */
export const SettingsFooterContext = createContext<HTMLElement | null>(null);

/** 保存安全区占位：独立使用（无分节外壳）时置于 SaveBar 之后，保证最后字段可滚到保存条上方（O6）。 */
export function SaveBarSpacer() {
  const footer = useContext(SettingsFooterContext);
  const {token} = theme.useToken();
  if (footer) {
    return null;
  }
  return <div aria-hidden style={{height: token.controlHeightLG + token.paddingLG * 2}} />;
}

export function SaveBar({
  dirty,
  saving,
  onSave,
  onReset,
}: {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onReset: () => void;
}) {
  const {token} = theme.useToken();
  const footer = useContext(SettingsFooterContext);
  const status = (
    <Typography.Text type="secondary">
      {dirty ? '有未保存的更改' : '所有更改已保存'}
    </Typography.Text>
  );
  const actions = (
    <Space>
      <Button aria-label="重置" onClick={onReset} disabled={!dirty || saving}>
        重置
      </Button>
      <Button aria-label="保存" type="primary" onClick={onSave} disabled={!dirty} loading={saving}>
        保存
      </Button>
    </Space>
  );
  const layout = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: token.margin,
  };
  if (footer) {
    return createPortal(
      <div
        aria-live="polite"
        style={{
          ...layout,
          width: '100%',
          padding: `${token.paddingSM}px ${token.paddingLG}px`,
          background: token.colorBgContainer,
          borderTop: `1px solid ${token.colorBorderSecondary}`,
        }}>
        {status}
        {actions}
      </div>,
      footer,
    );
  }
  return (
    <div
      aria-live="polite"
      style={{
        ...layout,
        position: 'sticky',
        // 吸底位置按滚动容器内容盒计算（不含 Content 24 内边距），负偏移让保存条贴住视口底边，
        // 避免条下方露出被遮挡内容的一线边缘（O6）。
        bottom: -token.paddingLG,
        marginTop: token.marginMD,
        padding: `${token.paddingSM}px ${token.paddingLG}px`,
        background: token.colorBgElevated,
        borderRadius: token.borderRadiusLG,
        boxShadow: token.boxShadowSecondary,
      }}>
      {status}
      {actions}
    </div>
  );
}
