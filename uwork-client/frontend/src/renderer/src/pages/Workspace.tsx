import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CaretDownOutlined,
  CaretRightOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { Button, Empty, Input, List, Space, Typography, message } from "antd";
import { useState } from "react";
import { detailOf, type SpaceRowView } from "../api";

/**
 * 工作空间页（阶段 5 T-a02；US-CLI-11/16；§8.6）：左侧两组、均可收起——
 * 上组「按会话」（未选空间的默认会话，平铺不支持分组）、下组「自定义空间」
 * （用户所建空间）。空态给「新建空间」入口＋一句解释（US-CLI-11 界面要点）。
 */

const SPACES_QUERY_KEY = ["workspace-spaces"];

function parseSpaces(result: { status: number; body: Record<string, unknown> }): SpaceRowView[] {
  if (result.status !== 200 || !Array.isArray(result.body.spaces)) return [];
  return result.body.spaces
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .map(
      (row): SpaceRowView => ({
        id: String(row.id ?? ""),
        name: String(row.name ?? ""),
        kind: row.kind === "default" ? "default" : "normal",
        status: String(row.status ?? "active"),
        default_session_id:
          typeof row.default_session_id === "string" ? row.default_session_id : null,
      }),
    )
    .filter((row) => row.id !== "" && row.status === "active");
}

interface SpaceGroupProps {
  title: string;
  items: SpaceRowView[];
  emptyText: string;
  actions?: (space: SpaceRowView) => React.ReactNode;
}

/** 收起式分组（两组语义同口径；aria-expanded 供组件测试断言）。 */
function SpaceGroup({ title, items, emptyText, actions }: SpaceGroupProps) {
  const [open, setOpen] = useState(true);
  return (
    <section aria-label={title}>
      <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <Button
          type="text"
          size="small"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          icon={open ? <CaretDownOutlined /> : <CaretRightOutlined />}
        >
          {title}
        </Button>
        <Typography.Text type="secondary">{items.length}</Typography.Text>
      </div>
      {open &&
        (items.length > 0 ? (
          <List
            size="small"
            dataSource={items}
            renderItem={(space) => (
              <List.Item
                key={space.id}
                actions={actions ? [actions(space)] : undefined}
                style={{ padding: "4px 0 4px 16px" }}
              >
                {space.name}
              </List.Item>
            )}
          />
        ) : (
          <Typography.Text type="secondary" style={{ display: "block", padding: "4px 0 4px 16px" }}>
            {emptyText}
          </Typography.Text>
        ))}
    </section>
  );
}

export function Workspace() {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const { data: result } = useQuery({
    queryKey: SPACES_QUERY_KEY,
    queryFn: () => window.uwork.workspace.list(),
  });
  const spaces = result === undefined ? [] : parseSpaces(result);
  const bySession = spaces.filter((space) => space.kind === "default"); // 上组：平铺
  const custom = spaces.filter((space) => space.kind === "normal"); // 下组

  const invalidate = () => queryClient.invalidateQueries({ queryKey: SPACES_QUERY_KEY });

  const createSpace = useMutation({
    mutationFn: (name: string) => window.uwork.workspace.create(name),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("空间已创建");
        setCreating(false);
        setDraftName("");
        void invalidate();
      } else {
        message.error(detailOf(outcome));
      }
    },
  });

  const renameSpace = useMutation({
    mutationFn: (input: { id: string; name: string }) =>
      window.uwork.workspace.rename(input.id, input.name),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("已重命名");
        setRenamingId(null);
        void invalidate();
      } else {
        message.error(detailOf(outcome));
      }
    },
  });

  const archiveSpace = useMutation({
    mutationFn: (id: string) => window.uwork.workspace.archive(id),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("已归档");
        void invalidate();
      } else {
        message.error(detailOf(outcome));
      }
    },
  });

  const customActions = (space: SpaceRowView) => (
    <Space size="small">
      {renamingId === space.id ? (
        <Input
          size="small"
          style={{ width: 160 }}
          value={renameDraft}
          onChange={(event) => setRenameDraft(event.target.value)}
          onPressEnter={() =>
            renameSpace.mutate({ id: space.id, name: renameDraft.trim() })
          }
          onBlur={() => setRenamingId(null)}
          aria-label="空间重命名输入"
        />
      ) : (
        <Button
          type="link"
          size="small"
          onClick={() => {
            setRenamingId(space.id);
            setRenameDraft(space.name);
          }}
        >
          重命名
        </Button>
      )}
      <Button
        type="link"
        size="small"
        danger
        onClick={() => archiveSpace.mutate(space.id)}
      >
        归档
      </Button>
    </Space>
  );

  return (
    <div style={{ minHeight: "100vh", padding: 24 }}>
      <Typography.Title level={4}>工作空间</Typography.Title>
      <div style={{ maxWidth: 520 }}>
        <SpaceGroup title="按会话" items={bySession} emptyText="暂无按会话默认空间" />
        <div style={{ height: 16 }} />
        <SpaceGroup
          title="自定义空间"
          items={custom}
          emptyText="暂无自定义空间"
          actions={customActions}
        />
        {custom.length === 0 && !creating && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="用工作空间组织会话、文件夹与记忆，不同任务的上下文互不干扰"
            style={{ marginTop: 16 }}
          >
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setCreating(true)}
            >
              新建空间
            </Button>
          </Empty>
        )}
        {(creating || custom.length > 0) && (
          <Space.Compact style={{ marginTop: 16, width: 320 }}>
            <Input
              placeholder="新空间名称"
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              onPressEnter={() => draftName.trim() && createSpace.mutate(draftName.trim())}
              aria-label="新空间名称"
            />
            <Button
              type="primary"
              loading={createSpace.isPending}
              disabled={!draftName.trim()}
              onClick={() => createSpace.mutate(draftName.trim())}
            >
              新建空间
            </Button>
          </Space.Compact>
        )}
      </div>
    </div>
  );
}
