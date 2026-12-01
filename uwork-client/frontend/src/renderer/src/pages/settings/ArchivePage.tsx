import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Empty, Typography, message } from "antd";
import type { ReactNode } from "react";
import { WorkspaceIcon } from "../../components/WorkspaceIcon";
import { DangerButton } from "../../components/ui/DangerButton";
import { useAuthStore } from "../../authStore";
import { deleteBlockedMessage } from "../../copy/errors";
import { formatDateTime } from "../../format/datetime";
import { useArchivedSessions, useArchivedSpaces } from "../../queries/workspace";
import { accountKey } from "../../queries/keys";
import { QueryState } from "../../components/QueryState";

function Section({ title, empty, isEmpty, children }: {
  title: string;
  empty: string;
  isEmpty: boolean;
  children: ReactNode;
}) {
  return (
    <section>
      <h2 className="uw-section-title">{title}</h2>
      <div className="uw-model-list" role="list">
        {isEmpty ? <Empty description={empty} /> : children}
      </div>
    </section>
  );
}

export function ArchivePage() {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const archivedSpaces = useArchivedSpaces();
  const archivedSessions = useArchivedSessions();
  const invalidate = () => void queryClient.invalidateQueries({
    queryKey: accountKey(accountId, "workspace"),
  });
  const restoreSpace = useMutation({
    mutationFn: (id: string) => window.uwork.workspace.restore(id),
    onSuccess: (result) => {
      if (result.status === 200) invalidate();
      else message.error("恢复失败，请重试");
    },
  });
  const restoreSession = useMutation({
    mutationFn: (id: string) => window.uwork.workspace.restoreSession(id),
    onSuccess: (result) => {
      if (result.status === 204) invalidate();
      else message.error("恢复失败，请重试");
    },
  });
  // —— 永久删除（T18；§14.6）：已归档项增加删除入口（DangerButton 统一危险动作）；204 即成功并刷新清单；
  // blocked→409 extra.reason 映射为可理解文案（资格最终裁决在删除端点）。 ——
  const deleteSpace = useMutation({
    mutationFn: (id: string) => window.uwork.workspace.deleteSpace(id),
    onSuccess: (result) => {
      if (result.status === 204) {
        message.success("工作空间已永久删除");
        invalidate();
      } else {
        message.error(deleteBlockedMessage(result));
      }
    },
    onError: () => message.error("工作空间删除失败，请重试"),
  });
  const deleteSession = useMutation({
    mutationFn: (id: string) => window.uwork.workspace.deleteSession(id),
    onSuccess: (result) => {
      if (result.status === 204) {
        message.success("任务已永久删除");
        invalidate();
      } else {
        message.error(deleteBlockedMessage(result));
      }
    },
    onError: () => message.error("任务删除失败，请重试"),
  });

  return (
    <div className="uw-archive">
      <Section title="已归档的工作空间" empty="暂无已归档的工作空间"
        isEmpty={(archivedSpaces.data ?? []).length === 0 && !archivedSpaces.isPending && archivedSpaces.error === null}>
        <QueryState query={archivedSpaces}>
          {() => (archivedSpaces.data ?? []).map((space) => (
            <div key={space.id} role="listitem" className="uw-model-row">
              <WorkspaceIcon icon={space.icon} color={space.color} />
              <div className="uw-model-row-main">
                <span className="uw-model-row-name">{space.name}</span>
                <Typography.Text type="secondary">归档于 {formatDateTime(space.updated_at)}</Typography.Text>
              </div>
              <Button
                size="small"
                loading={restoreSpace.isPending}
                onClick={() => restoreSpace.mutate(space.id)}
              >
                恢复
              </Button>
              {/* 组织空间不提供永久删除（§14.4：组织归属拒绝，入口不出现） */}
              {space.owner_type !== "organization" && (
                <DangerButton
                  size="small"
                  confirmTitle="永久删除工作空间"
                  confirmDescription={
                    <>
                      {/* §14.6：任务数取内核透传 session_count（含已归档会话）；
                          字段缺失时兜底原文案，不本地估算。 */}
                      <p>
                        {typeof space.session_count === "number"
                          ? `将永久删除该空间及其中 ${space.session_count} 个任务，删除后不可恢复。`
                          : "将永久删除该空间及其全部任务，删除后不可恢复。"}
                      </p>
                      <p>空间的记忆目录会一并清理；用户磁盘文件不会被删除。</p>
                    </>
                  }
                  okText="永久删除"
                  onConfirm={async () => { await deleteSpace.mutateAsync(space.id); }}
                >
                  永久删除
                </DangerButton>
              )}
            </div>
          ))}
        </QueryState>
      </Section>
      <Section title="已归档的任务" empty="暂无已归档的任务"
        isEmpty={(archivedSessions.data ?? []).length === 0 && !archivedSessions.isPending && archivedSessions.error === null}>
        <QueryState query={archivedSessions}>
          {() => (archivedSessions.data ?? []).map((row) => (
            <div key={row.session_id} role="listitem" className="uw-model-row">
              <div className="uw-model-row-main">
                <span className="uw-model-row-name">{row.name ?? row.session_id}</span>
                <Typography.Text type="secondary">归档于 {formatDateTime(row.archived_at)}</Typography.Text>
              </div>
              <Button
                size="small"
                loading={restoreSession.isPending}
                onClick={() => restoreSession.mutate(row.session_id)}
              >
                恢复
              </Button>
              <DangerButton
                size="small"
                confirmTitle="永久删除任务"
                confirmDescription={
                  <p>将永久删除该任务「{row.name ?? row.session_id}」及全部对话记录，且不可恢复。</p>
                }
                okText="永久删除"
                onConfirm={async () => { await deleteSession.mutateAsync(row.session_id); }}
              >
                永久删除
              </DangerButton>
            </div>
          ))}
        </QueryState>
      </Section>
    </div>
  );
}
