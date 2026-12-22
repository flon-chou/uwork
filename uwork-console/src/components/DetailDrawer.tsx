// DetailDrawer（console-ui.md §5.6/§6）：详情/版本/diff 右侧抽屉——保留列表上下文，弃页内追加 Card。
// 宽度 480–720；浮层表面 colorBgElevated + boxShadowSecondary（AntD 既有浮层 token 承载）。

import {Drawer} from 'antd';
import type {ReactNode} from 'react';

export default function DetailDrawer({
  open,
  title,
  width = 720,
  onClose,
  footer,
  children,
  rootClassName,
}: {
  open: boolean;
  title: ReactNode;
  /** 浮层选型规范 440–1120；窄屏全宽（§5.6） */
  width?: 440 | 480 | 560 | 640 | 720 | 880 | 1120 | '100%';
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
  rootClassName?: string;
}) {
  return (
    <Drawer
      open={open}
      title={title}
      size={width}
      onClose={onClose}
      footer={footer}
      rootClassName={rootClassName}
      destroyOnHidden>
      {children}
    </Drawer>
  );
}
