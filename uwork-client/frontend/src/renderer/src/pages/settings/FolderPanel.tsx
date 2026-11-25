import { useState } from "react";
import { FolderOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, List, Modal, Space, Tag, Typography, message } from "antd";
import { codeOf, detailOf, type FolderRowView, type SpaceRowView } from "../../api";
import { parseFolders } from "../../workspaceSpaces";

type ConfirmAction = { kind: "primary" | "unbind"; folder: FolderRowView } | null;

export function FolderPanel({ space }: { space: SpaceRowView }) {
  const queryClient = useQueryClient();
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const [needConfirm, setNeedConfirm] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const foldersKey = ["space-folders", space.id];
  const { data, isPending, error, refetch } = useQuery({
    queryKey: foldersKey,
    queryFn: async () => {
      const result = await window.uwork.workspace.folders(space.id);
      if (result.status !== 200) throw new Error(detailOf(result));
      return parseFolders(result);
    },
  });
  const folders = data ?? [];
  const invalidate = () => queryClient.invalidateQueries({ queryKey: foldersKey });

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
        message.success("已设为主文件夹（新会话执行根变更，§8.3）");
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
    <section aria-label={`${space.name} 文件夹`} className="uw-ws-panel">
      <Typography.Text strong>「{space.name}」绑定文件夹</Typography.Text>
      {isPending ? (
        <Typography.Text type="secondary">文件夹加载中…</Typography.Text>
      ) : error !== null ? (
        <div className="uw-ws-query-error" role="status">
          <span>文件夹加载失败</span>
          <Button size="small" onClick={() => void refetch()}>重试</Button>
        </div>
      ) : folders.length > 0 ? (
        <List size="small" dataSource={folders} renderItem={(folder) => (
          <List.Item key={folder.id} actions={[
            folder.is_primary ? <Tag key="primary" className="uw-tag-primary">主文件夹</Tag> : (
              <Button key="set-primary" type="link" size="small"
                onClick={() => setConfirmAction({ kind: "primary", folder })}>设为主</Button>
            ),
            <Button key="unbind" type="link" size="small" danger
              onClick={() => setConfirmAction({ kind: "unbind", folder })}>解绑</Button>,
          ]}>
            <Space size="small">
              {folder.real_path}
              {!folder.available && <Tag className="uw-tag-error">已失效</Tag>}
            </Space>
          </List.Item>
        )} />
      ) : (
        <Typography.Text type="secondary" style={{ display: "block", marginTop: 8 }}>
          暂无绑定文件夹；无绑定时新会话执行根回落账号层空间目录（§8.2）。
        </Typography.Text>
      )}
      <Button aria-label="添加文件夹" icon={<FolderOutlined />} loading={bindFolder.isPending}
        onClick={() => void chooseFolder()}>
        添加文件夹
      </Button>
      {pendingPath !== null && <Typography.Text type="secondary">{pendingPath}</Typography.Text>}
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
      <Modal open={confirmAction?.kind === "unbind"} title="确认解绑文件夹"
        okText="确认解绑" cancelText="取消"
        onOk={() => { if (confirmAction !== null) unbind.mutate(confirmAction.folder.id); }}
        onCancel={() => setConfirmAction(null)}>
        解绑只移除工作空间绑定，磁盘文件保留；被执行根占用时内核会拒绝。
      </Modal>
    </section>
  );
}
