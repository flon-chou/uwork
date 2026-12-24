import { useEffect, useState } from "react";
import { Button, Typography } from "antd";
import { CreateWorkspaceModal } from "../../components/CreateWorkspaceModal";
import { useWorkspaces } from "../../queries/workspace";
import { MemoryPanel } from "./MemoryPanel";
import { SpaceGroup } from "./SpaceGroup";
import { SettingsEmpty } from "../../components/settings/SettingsLayout";

export function MemoryPage() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const { data, isPending, error, refetch } = useWorkspaces();
  const spaces = data ?? [];
  const selected = spaces.find((space) => space.id === selectedId) ?? null;

  useEffect(() => {
    if (selected === null && spaces.length > 0) setSelectedId(spaces[0].id);
  }, [selected, spaces]);

  if (spaces.length === 0 && !isPending && error === null) {
    return (
      <div className="uw-settings-empty">
        <SettingsEmpty action={<Button type="primary" onClick={() => setCreateOpen(true)}>新建工作空间</Button>}>
          还没有工作空间
        </SettingsEmpty>
        <CreateWorkspaceModal
          open={createOpen}
          onCancel={() => setCreateOpen(false)}
          onCreated={(spaceId) => {
            setCreateOpen(false);
            setSelectedId(spaceId);
            void refetch();
          }}
        />
      </div>
    );
  }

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
            <SpaceGroup title="任务默认空间" items={spaces.filter((space) => space.kind === "default")}
              emptyText="暂无任务默认空间" selectedId={selectedId} onSelect={(space) => setSelectedId(space.id)} />
            <SpaceGroup title="工作空间" items={spaces.filter((space) => space.kind === "normal")}
              emptyText="暂无工作空间" selectedId={selectedId} onSelect={(space) => setSelectedId(space.id)} />
          </>
        )}
      </aside>
      <div className="uw-settings-split-main">
        {isPending ? (
          <Typography.Text type="secondary">记忆加载中…</Typography.Text>
        ) : error !== null ? (
          <Typography.Text type="secondary">工作空间暂不可用</Typography.Text>
        ) : selected === null ? (
          <SettingsEmpty>该空间暂无记忆</SettingsEmpty>
        ) : (
          <MemoryPanel key={selected.id} space={selected} />
        )}
      </div>
    </div>
  );
}
