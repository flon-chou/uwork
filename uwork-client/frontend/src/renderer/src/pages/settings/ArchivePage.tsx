import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Empty, Typography, message } from "antd";
import type { ReactNode } from "react";
import type { AuthCallResult } from "../../api";
import { WorkspaceIcon } from "../../components/WorkspaceIcon";
import { useAuthStore } from "../../authStore";
import { formatDateTime } from "../../format/datetime";
import { accountKey } from "../../queries/keys";
import { parseArchivedSpaces } from "../../workspaceSpaces";
import { QueryState } from "../../components/QueryState";

interface ArchivedSessionRow {
  session_id: string;
  space_id: string;
  archived_at: string;
  name?: string;
}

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
  const archivedSpaces = useQuery({
    queryKey: accountKey(accountId, "workspace", "archived"),
    queryFn: async () => {
      const result = await window.uwork.workspace.listArchived();
      if (result.status !== 200) throw new Error("归档空间读取失败");
      return parseArchivedSpaces(result);
    },
  });
  const archivedSessions = useQuery({
    queryKey: accountKey(accountId, "workspace", "archived-sessions"),
    queryFn: async (): Promise<ArchivedSessionRow[]> => {
      const result: AuthCallResult = await window.uwork.workspace.listArchivedSessions();
      if (result.status !== 200 || !Array.isArray(result.body.archived)) {
        throw new Error("归档任务读取失败");
      }
      return result.body.archived as ArchivedSessionRow[];
    },
  });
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
