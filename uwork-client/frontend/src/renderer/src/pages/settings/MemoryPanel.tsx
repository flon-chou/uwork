import { useState } from "react";
import { ThunderboltOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, List, Modal, Space, Tag, Typography, message } from "antd";
import { detailOf, type MemoryEntryView, type SpaceRowView } from "../../api";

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
  const queryClient = useQueryClient();
  const [pendingDelete, setPendingDelete] = useState<MemoryEntryView | null>(null);
  const memoriesKey = ["space-memories", space.id];
  const { data, isPending, error, refetch } = useQuery({
    queryKey: memoriesKey,
    queryFn: async () => {
      const result = await window.uwork.workspace.memories(space.id);
      if (result.status !== 200) throw new Error(detailOf(result));
      return parseMemories(result);
    },
  });
  const memories = data ?? [];
  const invalidate = () => queryClient.invalidateQueries({ queryKey: memoriesKey });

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
        setPendingDelete(null);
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
        <List size="small" dataSource={memories} renderItem={(entry) => (
          <List.Item key={entry.id} actions={[
            <Button key="delete" type="link" size="small" danger
              onClick={() => setPendingDelete(entry)}>删除</Button>,
          ]}>
            <Space size="small" direction="vertical">
              <Space size="small">
                <Tag className={entry.kind === "digest" ? "uw-tag-gold" : "uw-tag-success"}>
                  {entry.kind === "digest" ? "整理产物" : "会话记忆"}
                </Tag>
                <Typography.Text strong>{entry.title}</Typography.Text>
              </Space>
              <Typography.Text type="secondary" className="uw-memory-content">{entry.content}</Typography.Text>
            </Space>
          </List.Item>
        )} />
      ) : (
        <Typography.Text type="secondary" style={{ display: "block", marginTop: 8 }}>
          暂无记忆条目；会话回写与整理产物将在此展示。
        </Typography.Text>
      )}
      <Modal open={pendingDelete !== null} title="确认删除记忆条目" okText="删除" cancelText="取消"
        onOk={() => { if (pendingDelete !== null) remove.mutate(pendingDelete.id); }}
        onCancel={() => setPendingDelete(null)}>
        删除后该条记忆不再参与后续检索，且无法恢复。
      </Modal>
    </section>
  );
}
