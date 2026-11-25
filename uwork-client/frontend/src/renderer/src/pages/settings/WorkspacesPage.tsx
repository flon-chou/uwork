import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Empty, Input, Modal, Typography, message } from "antd";
import { useSearchParams } from "react-router";
import { detailOf } from "../../api";
import { WorkspaceMetaFields } from "../../components/WorkspaceMetaFields";
import { invalidateSidebar } from "../../components/SessionTree";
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
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["workspace-spaces"],
    queryFn: async () => {
      const result = await window.uwork.workspace.list();
      if (result.status !== 200) throw new Error(detailOf(result));
      return parseSpaces(result);
    },
  });
  const normalSpaces = (data ?? []).filter((space) => space.kind === "normal");
  const selected = normalSpaces.find((space) => space.id === selectedId) ?? null;

  useEffect(() => {
    if (selected === null) return;
    setName(selected.name);
    setIcon(selected.icon ?? "folder");
    setColor(selected.color ?? "teal");
    setSaveError(null);
  }, [selected?.id, selected?.name, selected?.icon, selected?.color]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["workspace-spaces"] });
    invalidateSidebar(queryClient);
  };

  const save = async () => {
    if (selected === null || name.trim() === "") return;
    setSaving(true);
    setSaveError(null);
    try {
      const outcome = await window.uwork.workspace.update(selected.id, {
        name: name.trim(), icon, color,
      });
      if (outcome.status !== 200) {
        setSaveError(detailOf(outcome));
        return;
      }
      message.success("工作空间已保存");
      invalidate();
    } catch {
      setSaveError("工作空间保存失败，请重试");
    } finally {
      setSaving(false);
    }
  };

  const archive = async () => {
    if (selected === null) return;
    setArchiving(true);
    setArchiveError(null);
    try {
      const outcome = await window.uwork.workspace.archive(selected.id);
      if (outcome.status !== 200) {
        setArchiveError(detailOf(outcome));
        return;
      }
      message.success("工作空间已归档");
      setArchiveOpen(false);
      setSearchParams({});
      invalidate();
    } catch {
      setArchiveError("工作空间归档失败，请重试");
    } finally {
      setArchiving(false);
    }
  };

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
          <SpaceGroup title="工作空间" items={normalSpaces} emptyText="暂无自定义空间"
            selectedId={selectedId} onSelect={(space) => setSearchParams({ space: space.id })} />
        )}
      </aside>
      <div className="uw-settings-split-main">
        {isPending ? (
          <Typography.Text type="secondary">工作空间加载中…</Typography.Text>
        ) : error !== null ? (
          <Typography.Text type="secondary">工作空间暂不可用</Typography.Text>
        ) : selected === null ? (
          <Empty description="选择左侧工作空间进行维护" />
        ) : (
          <div className="uw-ws-detail">
            <div className="uw-ws-meta-field">
              <label className="uw-ws-meta-label" htmlFor="uw-settings-space-name">名称</label>
              <Input id="uw-settings-space-name" maxLength={60} value={name}
                onChange={(event) => setName(event.target.value)} />
            </div>
            <WorkspaceMetaFields icon={icon} color={color}
              onIconChange={setIcon} onColorChange={setColor} />
            {saveError !== null && <Typography.Text type="danger" role="alert">{saveError}</Typography.Text>}
            <Button type="primary" loading={saving} disabled={name.trim() === ""} onClick={() => void save()}>
              保存更改
            </Button>
            <FolderPanel key={selected.id} space={selected} />
            <Button danger onClick={() => { setArchiveError(null); setArchiveOpen(true); }}>归档空间</Button>
          </div>
        )}
      </div>
      <Modal open={archiveOpen} title="确认归档工作空间" okText="确认归档" cancelText="取消"
        confirmLoading={archiving} onOk={() => void archive()} onCancel={() => setArchiveOpen(false)}>
        只归档空间，不删除磁盘文件。
        {archiveError !== null && <Typography.Text type="danger" role="alert">{archiveError}</Typography.Text>}
      </Modal>
    </div>
  );
}
