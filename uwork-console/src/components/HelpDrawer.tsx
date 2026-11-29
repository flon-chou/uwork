// HelpDrawer（console-ui.md §6；O12）：页内帮助抽屉——前置条件、操作顺序、失败恢复与影响面
// 写在页内，不猜外部 URL；关闭按钮可访问名为「关闭」。

import {Button, Drawer, Typography} from 'antd';
import {CloseOutlined} from '@ant-design/icons';
import type {ReactNode} from 'react';

export default function HelpDrawer({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={title}
      width={440}
      footer={null}
      closeIcon={<Button aria-label="关闭" type="text" size="small" icon={<CloseOutlined />} />}>
      <Typography.Paragraph>{children}</Typography.Paragraph>
    </Drawer>
  );
}
