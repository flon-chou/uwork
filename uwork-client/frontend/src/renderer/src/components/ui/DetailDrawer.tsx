import { Drawer } from "antd";
import type { ReactNode } from "react";

export interface DetailDrawerProps {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

export function DetailDrawer({ open, title, onClose, children }: DetailDrawerProps) {
  return <Drawer open={open} title={title} onClose={onClose} size={480}>{children}</Drawer>;
}
