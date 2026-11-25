import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Empty, Typography } from "antd";
import { detailOf } from "../../api";
import { parseSpaces } from "../../workspaceSpaces";
import { MemoryPanel } from "./MemoryPanel";
import { SpaceGroup } from "./SpaceGroup";

export function MemoryPage() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["workspace-spaces"],
    queryFn: async () => {
      const result = await window.uwork.workspace.list();
      if (result.status !== 200) throw new Error(detailOf(result));
      return parseSpaces(result);
    },
  });
  const spaces = data ?? [];
  const selected = spaces.find((space) => space.id === selectedId) ?? null;

  useEffect(() => {
    if (selected === null && spaces.length > 0) setSelectedId(spaces[0].id);
  }, [selected, spaces]);

  return (
    <div className="uw-settings-split">
      <aside className="uw-settings-split-side">
        {isPending ? (
          <Typography.Text type="secondary">工作空间加载中…</Typography.Text>
        ) : error !== null ? (
          <div className="uw-ws-query-error" role="status">
            <span>工作空间加载失败</span>
            <Button size="small" onClick={() => void refetch()}>重试</Button>
          </div>
        ) : (
          <>
            <SpaceGroup title="按会话" items={spaces.filter((space) => space.kind === "default")}
              emptyText="暂无按会话默认空间" selectedId={selectedId} onSelect={(space) => setSelectedId(space.id)} />
            <SpaceGroup title="自定义空间" items={spaces.filter((space) => space.kind === "normal")}
              emptyText="暂无自定义空间" selectedId={selectedId} onSelect={(space) => setSelectedId(space.id)} />
          </>
        )}
      </aside>
      <div className="uw-settings-split-main">
        {isPending ? (
          <Typography.Text type="secondary">记忆加载中…</Typography.Text>
        ) : error !== null ? (
          <Typography.Text type="secondary">工作空间暂不可用</Typography.Text>
        ) : selected === null ? (
          <Empty description="选择左侧空间，查看记忆" />
        ) : (
          <MemoryPanel key={selected.id} space={selected} />
        )}
      </div>
    </div>
  );
}
