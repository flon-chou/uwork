import {Button, Space, Typography, theme} from 'antd';

/** 保存安全区占位：置于 SaveBar 之后，保证最后字段可滚到保存条上方（O6）。 */
export function SaveBarSpacer() {
  const {token} = theme.useToken();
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
  return (
    <div
      aria-live="polite"
      style={{
        position: 'sticky',
        bottom: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: token.margin,
        marginTop: token.marginMD,
        padding: `${token.paddingSM}px ${token.paddingLG}px`,
        background: token.colorBgElevated,
        borderRadius: token.borderRadiusLG,
        boxShadow: token.boxShadowSecondary,
      }}>
      <Typography.Text type="secondary">
        {dirty ? '有未保存的更改' : '所有更改已保存'}
      </Typography.Text>
      <Space>
        <Button aria-label="重置" onClick={onReset} disabled={!dirty || saving}>
          重置
        </Button>
        <Button aria-label="保存" type="primary" onClick={onSave} disabled={!dirty} loading={saving}>
          保存
        </Button>
      </Space>
    </div>
  );
}
