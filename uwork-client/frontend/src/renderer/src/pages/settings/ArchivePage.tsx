import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Empty, Typography, message } from "antd";
import type { ReactNode } from "react";
import { WorkspaceIcon } from "../../components/WorkspaceIcon";
import { useAuthStore } from "../../authStore";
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
            </div>
          ))}
        </QueryState>
      </Section>
    </div>
  );
}
