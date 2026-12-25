import { ThunderboltOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Space, Tag, Typography } from "antd";
import { useState } from "react";
import { detailOf, type MemoryEntryView, type SpaceRowView } from "../../api";
import { DataList } from "../../components/ui/DataList";
import { DataRow } from "../../components/ui/DataRow";
import { DangerButton } from "../../components/ui/DangerButton";
import { formatDateTime } from "../../format/datetime";
import { useMemories } from "../../queries/workspace";

function parseMemories(result: { status: number; body: Record<string, unknown> }): MemoryEntryView[] {
  if (result.status !== 200 || !Array.isArray(result.body.memories)) return [];
  return result.body.memories
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .map((row): MemoryEntryView => ({
      id: String(row.id ?? ""),
      kind: row.kind === "digest" ? "digest" : "daily",
      title: String(row.title ?? row.id ?? ""),
      content: String(row.content ?? ""),
      updated_at: String(row.updated_at ?? ""),
    }))
    .filter((row) => row.id !== "");
}

export function MemoryPanel({ space }: { space: SpaceRowView }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState<string | null>(null);
  const { data, isPending, error, refetch } = useMemories(space.id);
  const memories = (data ?? []) as MemoryEntryView[];
  const invalidate = () => queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === "account" && query.queryKey[2] === "memories" });

  const dream = useMutation({
    mutationFn: () => window.uwork.workspace.dream(space.id),
    onSuccess: (outcome) => {
      const body = outcome.body as { ran?: boolean; reason?: string };
      if (outcome.status === 200 && body.ran) {
        message.success("记忆整理已触发");
        void invalidate();
      } else if (outcome.status === 200) {
        message.info(body.reason ?? "本次未触发整理");
      } else {
        message.error(detailOf(outcome));
      }
    },
    onError: () => message.error("记忆整理失败，请重试"),
  });
  const remove = useMutation({
    mutationFn: (memoryId: string) => window.uwork.workspace.deleteMemory(space.id, memoryId),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("记忆条目已删除");
        void invalidate();
      } else {
        message.error(detailOf(outcome));
      }
    },
    onError: () => message.error("记忆条目删除失败，请重试"),
  });

  return (
    <section aria-label={`${space.name} 记忆`} className="uw-ws-panel">
      <div className="uw-ws-panel-head">
        <Typography.Text strong>「{space.name}」记忆</Typography.Text>
        <Button size="small" icon={<ThunderboltOutlined />} loading={dream.isPending}
          onClick={() => dream.mutate()}>立即整理记忆</Button>
      </div>
      {isPending ? (
        <Typography.Text type="secondary">记忆加载中…</Typography.Text>
      ) : error !== null ? (
        <div className="uw-ws-query-error" role="status">
          <span>记忆加载失败</span>
          <Button size="small" onClick={() => void refetch()}>重试</Button>
        </div>
      ) : memories.length > 0 ? (
        <DataList items={memories} rowKey="id" render={(entry) => (
          <DataRow key={entry.id} title={<Space size="small"><Tag className={entry.kind === "digest" ? "uw-tag-gold" : "uw-tag-success"}>{entry.kind === "digest" ? "整理产物" : "会话记忆"}</Tag><Typography.Text strong>{entry.title}</Typography.Text></Space>}
            description={<Space orientation="vertical" size={4}><Typography.Text type="secondary" className="uw-memory-content">{expanded === entry.id ? entry.content : `${entry.content.slice(0, 80)}${entry.content.length > 80 ? "…" : ""}`}</Typography.Text><Typography.Text type="secondary">更新于 {formatDateTime(entry.updated_at)}</Typography.Text></Space>}
            actions={<Space size={4}><Button type="link" size="small" onClick={() => void navigator.clipboard?.writeText(entry.content)}>复制</Button><Button type="link" size="small" onClick={() => setExpanded((value) => value === entry.id ? null : entry.id)}>{expanded === entry.id ? "收起" : "展开"}</Button><DangerButton type="link" size="small" confirmTitle="确认删除记忆条目"
              confirmDescription="删除后该条记忆不再参与后续检索，且无法恢复。"
              okText="删除" onConfirm={() => remove.mutate(entry.id)}>删除</DangerButton></Space>} />
        )} />
      ) : (
        <Typography.Text type="secondary" className="uw-block-note">
          该空间暂无记忆
        </Typography.Text>
      )}
    </section>
  );
}
