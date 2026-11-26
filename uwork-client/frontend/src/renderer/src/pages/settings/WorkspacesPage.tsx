import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Empty, Input, Modal, Typography, message } from "antd";
import { useSearchParams } from "react-router";
import { detailOf } from "../../api";
import { WorkspaceMetaFields } from "../../components/WorkspaceMetaFields";
import { CreateWorkspaceModal } from "../../components/CreateWorkspaceModal";
import { DangerButton } from "../../components/ui/DangerButton";
import { invalidateSidebar } from "../../components/SessionTree";
import { useWorkspaces } from "../../queries/workspace";
import { parseSpaces } from "../../workspaceSpaces";
import { FolderPanel } from "./FolderPanel";
import { SpaceGroup } from "./SpaceGroup";

export function WorkspacesPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get("space");
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("folder");
  const [color, setColor] = useState("teal");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingSelect, setPendingSelect] = useState<string | null>(null);
  const { data, isPending, error, refetch } = useWorkspaces();
  const spaces = data ?? [];
  const selected = spaces.find((space) => space.id === selectedId) ?? null;
  const dirty = selected !== null && (name !== selected.name || icon !== (selected.icon ?? "folder") || color !== (selected.color ?? "teal"));

  useEffect(() => {
    if (spaces.length === 0 || selectedId !== null) return;
    setSearchParams({ space: spaces[0].id }, { replace: true });
  }, [spaces, selectedId, setSearchParams]);
  useEffect(() => {
    if (selected === null) return;
    setName(selected.name);
    setIcon(selected.icon ?? "folder");
    setColor(selected.color ?? "teal");
    setSaveError(null);
  }, [selected?.id, selected?.name, selected?.icon, selected?.color]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === "account" && query.queryKey[2] === "workspaces" });
    invalidateSidebar(queryClient);
  };
  const selectSpace = (id: string) => dirty ? setPendingSelect(id) : setSearchParams({ space: id });
  const save = async () => {
    if (selected === null || name.trim() === "") return;
    setSaving(true);
    setSaveError(null);
    try {
      const outcome = await window.uwork.workspace.update(selected.id, { name: name.trim(), icon, color });
      if (outcome.status !== 200) { setSaveError(detailOf(outcome)); return; }
      message.success("工作空间已保存");
      invalidate();
    } catch { setSaveError("工作空间保存失败，请重试"); }
    finally { setSaving(false); }
  };
  const archive = async () => {
    if (selected === null) return;
    setArchiving(true);
    setArchiveError(null);
    try {
      const outcome = await window.uwork.workspace.archive(selected.id);
      if (outcome.status !== 200) { setArchiveError(detailOf(outcome)); return; }
      message.success("工作空间已归档");
      setArchiveOpen(false);
      setSearchParams({});
      invalidate();
    } catch { setArchiveError("工作空间归档失败，请重试"); }
    finally { setArchiving(false); }
  };
  const convertDefault = async () => {
    if (selected === null) return;
    const outcome = await window.uwork.workspace.convertDefault(selected.id);
    if (outcome.status === 200) { message.success("已转为普通工作空间"); invalidate(); }
    else message.error(detailOf(outcome));
  };
  const renderGroup = (title: string, items: typeof spaces, emptyText: string) => (
    <SpaceGroup title={title} items={items} emptyText={emptyText} selectedId={selectedId} onSelect={(space) => selectSpace(space.id)} />
  );
  return (
    <div className="uw-settings-split">
      <aside className="uw-settings-split-side">
        {isPending ? <Typography.Text type="secondary">工作空间加载中…</Typography.Text> : error !== null ? (
          <div className="uw-ws-query-error" role="status"><span>工作空间加载失败</span><Button size="small" onClick={() => void refetch()}>重试</Button></div>
        ) : (
          <>
            {renderGroup("按会话默认空间", spaces.filter((space) => space.kind === "default"), "暂无按会话默认空间")}
            {renderGroup("自定义空间", spaces.filter((space) => space.kind === "normal"), "暂无自定义空间")}
            <Button className="uw-create-space" onClick={() => setCreateOpen(true)}>新建工作空间</Button>
          </>
        )}
      </aside>
      <div className="uw-settings-split-main">
        {isPending ? <Typography.Text type="secondary">工作空间加载中…</Typography.Text> : error !== null ? <Typography.Text type="secondary">工作空间暂不可用</Typography.Text> : selected === null ? (
          <Empty description="选择左侧工作空间进行维护" />
        ) : (
          <div className="uw-ws-detail">
            <div className="uw-ws-meta-field"><label className="uw-ws-meta-label" htmlFor="uw-settings-space-name">名称</label>
              <Input id="uw-settings-space-name" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /></div>
            <WorkspaceMetaFields icon={icon} color={color} onIconChange={setIcon} onColorChange={setColor} />
            {saveError !== null && <Typography.Text type="danger" role="alert">{saveError}</Typography.Text>}
            <Button type="primary" loading={saving} disabled={!dirty || name.trim() === ""} onClick={() => void save()}>保存更改</Button>
            {selected.kind === "default" && <Button onClick={() => void convertDefault()}>转为普通空间</Button>}
            <FolderPanel key={selected.id} space={selected} />
            <DangerButton confirmTitle="确认归档工作空间" confirmDescription="只归档空间，不删除磁盘文件。" okText="确认归档"
              onConfirm={archive}>归档空间</DangerButton>
          </div>
        )}
      </div>
      <Modal open={archiveOpen} title="确认归档工作空间" okText="确认归档" cancelText="取消" confirmLoading={archiving}
        onOk={() => void archive()} onCancel={() => setArchiveOpen(false)}>只归档空间，不删除磁盘文件。{archiveError !== null && <Typography.Text type="danger">{archiveError}</Typography.Text>}</Modal>
      <Modal open={pendingSelect !== null} title="有未保存的更改" okText="放弃并切换" cancelText="继续编辑"
        onOk={() => { if (pendingSelect !== null) setSearchParams({ space: pendingSelect }); setPendingSelect(null); }}
        onCancel={() => setPendingSelect(null)}>切换后将丢失当前未保存的修改。</Modal>
      <CreateWorkspaceModal open={createOpen} onCancel={() => setCreateOpen(false)} onCreated={(id) => { setCreateOpen(false); invalidate(); setSearchParams({ space: id }); }} />
    </div>
  );
}
