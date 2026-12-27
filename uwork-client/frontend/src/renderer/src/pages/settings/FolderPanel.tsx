import { useState } from "react";
import { FolderOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Checkbox, Modal, Space, Tag, Typography } from "antd";
import { codeOf, detailOf, type FolderRowView, type SpaceRowView } from "../../api";
import { parseFolders } from "../../workspaceSpaces";
import { DataList } from "../../components/ui/DataList";
import { DataRow } from "../../components/ui/DataRow";
import { DangerButton } from "../../components/ui/DangerButton";
import { useWorkspaceFolders } from "../../queries/workspace";

type ConfirmAction = { kind: "primary"; folder: FolderRowView } | null;

export function FolderPanel({ space }: { space: Pick<SpaceRowView, "id" | "name"> }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const [needConfirm, setNeedConfirm] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const { data, isPending, error, refetch } = useWorkspaceFolders(space.id);
  const folders = data ?? [];
  const invalidate = () => queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === "account" && query.queryKey[2] === "workspace-folders" });

  const bindFolder = useMutation({
    mutationFn: (input: { path: string; confirmed: boolean }) =>
      window.uwork.workspace.bindFolder(space.id, input.path, input.confirmed),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("文件夹已绑定");
        setPendingPath(null);
        setNeedConfirm(false);
        setConfirmed(false);
        setActionError(null);
        void invalidate();
        setPendingPath(null);
      } else if (codeOf(outcome) === "SPACE_FOLDER_CONFIRM_REQUIRED") {
        setNeedConfirm(true);
        setConfirmed(false);
        setActionError(null);
      } else {
        const detail = detailOf(outcome);
        setActionError(detail);
        message.error(detail);
      }
    },
    onError: () => {
      setActionError("文件夹绑定失败，请重试");
      message.error("文件夹绑定失败，请重试");
    },
  });
  const setPrimary = useMutation({
    mutationFn: (folderId: string) => window.uwork.workspace.setPrimary(space.id, folderId),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("已设为主文件夹（新会话执行根变更）");
        setConfirmAction(null);
        void invalidate();
      } else {
        message.error(detailOf(outcome));
      }
    },
    onError: () => message.error("主文件夹设置失败，请重试"),
  });
  const unbind = useMutation({
    mutationFn: (folderId: string) => window.uwork.workspace.unbind(space.id, folderId),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("已解绑（磁盘文件保留）");
        setConfirmAction(null);
        void invalidate();
      } else {
        message.error(detailOf(outcome));
      }
    },
    onError: () => message.error("文件夹解绑失败，请重试"),
  });

  const chooseFolder = async () => {
    try {
      const result = await window.uwork.workspace.pickFolder();
      if (result.canceled || result.path === null) return;
      setPendingPath(result.path);
      setNeedConfirm(false);
      setConfirmed(false);
      setActionError(null);
      bindFolder.mutate({ path: result.path, confirmed: false });
    } catch {
      setActionError("文件夹选择失败，请重试");
    }
  };

  return (
    <section aria-label={`${space.name} 文件夹`} className="uw-folder-bind-panel">
      <Typography.Text type="secondary" className="uw-folder-bind-intro">
        在此工作空间的会话中，Agent 会在主文件夹内工作。
      </Typography.Text>
      {isPending ? (
        <Typography.Text type="secondary">文件夹加载中…</Typography.Text>
      ) : error !== null ? (
        <div className="uw-ws-query-error" role="status">
          <span>文件夹加载失败</span>
          <Button size="small" onClick={() => void refetch()}>重试</Button>
        </div>
      ) : folders.length > 0 ? (
        <div className="uw-folder-bind-list">
          <Typography.Text type="secondary" className="uw-folder-bind-caption">
            {`已绑定的文件夹（${folders.length}）`}
          </Typography.Text>
          <DataList items={folders} rowKey="id" render={(folder) => (
            <DataRow key={folder.id} title={folder.real_path} description={!folder.available ? <Tag className="uw-tag-error">已失效</Tag> : null}
              actions={(
                <Space size="small">
                  {folder.is_primary ? <Tag className="uw-tag-primary">主文件夹</Tag> : <Button type="link" size="small" onClick={() => setConfirmAction({ kind: "primary", folder })}>设为主</Button>}
                  <DangerButton type="link" size="small" confirmTitle="确认解绑文件夹"
                    confirmDescription="解绑只移除工作空间绑定，磁盘文件保留；被执行根占用时内核会拒绝。"
                    okText="确认解绑" onConfirm={() => unbind.mutate(folder.id)}>解绑</DangerButton>
                </Space>
              )} />
          )} />
        </div>
      ) : (
        <div className="uw-folder-bind-empty">
          <Typography.Text type="secondary">暂无绑定文件夹；新会话会使用空间默认目录。</Typography.Text>
        </div>
      )}
      <Button type="primary" block aria-label="添加文件夹" icon={<FolderOutlined />} loading={bindFolder.isPending}
        onClick={() => void chooseFolder()}>
        添加文件夹
      </Button>
      {pendingPath !== null && needConfirm && <Typography.Text type="secondary">{pendingPath}</Typography.Text>}
      {needConfirm && (
        <div className="uw-ws-confirm-row">
          <Checkbox checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)}>
            我确认该目录位于网络盘或可移动盘，路径可能失效
          </Checkbox>
          <Button type="primary" disabled={!confirmed} loading={bindFolder.isPending}
            onClick={() => bindFolder.mutate({ path: pendingPath ?? "", confirmed: true })}>
            确认绑定
          </Button>
        </div>
      )}
      {actionError !== null && (
        <div className="uw-ws-query-error" role="alert">
          <span>{actionError}</span>
          <Button size="small" onClick={() => pendingPath === null
            ? void chooseFolder()
            : bindFolder.mutate({ path: pendingPath, confirmed })}>重试</Button>
        </div>
      )}
      <Modal open={confirmAction?.kind === "primary"} title="确认设为主文件夹"
        okText="确认设主" cancelText="取消"
        onOk={() => { if (confirmAction !== null) setPrimary.mutate(confirmAction.folder.id); }}
        onCancel={() => setConfirmAction(null)}>
        设主后会影响之后新建会话的执行根，已有会话仍使用原执行根快照。
      </Modal>
    </section>
  );
}
