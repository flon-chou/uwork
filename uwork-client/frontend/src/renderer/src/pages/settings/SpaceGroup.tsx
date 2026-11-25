import { useState } from "react";
import { CaretDownOutlined, CaretRightOutlined } from "@ant-design/icons";
import { Button, Typography } from "antd";
import type { SpaceRowView } from "../../api";
import { WorkspaceIcon } from "../../components/WorkspaceIcon";
import "../../components/workspace.css";

interface SpaceGroupProps {
  title: string;
  items: SpaceRowView[];
  emptyText: string;
  selectedId?: string | null;
  onSelect?: (space: SpaceRowView) => void;
}

export function SpaceGroup({ title, items, emptyText, selectedId, onSelect }: SpaceGroupProps) {
  const [open, setOpen] = useState(true);
  return (
    <section aria-label={title} className="uw-ws-group">
      <div className="uw-ws-group-head">
        <Button type="text" size="small" aria-label={title} aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          icon={open ? <CaretDownOutlined /> : <CaretRightOutlined />}>
          {title}
        </Button>
        <span className="uw-ws-count">{items.length}</span>
      </div>
      {open && (items.length > 0 ? (
        items.map((space) => (
          <div key={space.id} className={`uw-ws-row${selectedId === space.id ? " uw-ws-row-selected" : ""}`}>
            <Button type="text" size="small" className="uw-ws-name" onClick={() => onSelect?.(space)}>
              <WorkspaceIcon icon={space.icon} color={space.color} />
              <span>{space.name}</span>
            </Button>
          </div>
        ))
      ) : (
        <Typography.Text type="secondary" className="uw-ws-empty-text">{emptyText}</Typography.Text>
      ))}
    </section>
  );
}
