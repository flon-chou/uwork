import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CaretDownOutlined,
  CaretRightOutlined,
  PlusOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { Button, Checkbox, Empty, Input, List, Modal, Select, Space, Tag, Typography, message } from "antd";
import { useState } from "react";
import { useSearchParams } from "react-router";
import {
  detailOf,
  type FolderRowView,
  type MemoryEntryView,
  type SpaceRowView,
} from "../api";
import { useChatDraft } from "../useChatDraft";
import { invalidateSidebar } from "../components/SessionTree";
import "./workspace.css";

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
        icon: typeof row.icon === "string" ? row.icon : null,
        color: typeof row.color === "string" ? row.color : null,
        updated_at: typeof row.updated_at === "string" ? row.updated_at : "",
      }),
    )
    .filter((row) => row.id !== "" && row.status === "active");
}

interface SpaceGroupProps {
  title: string;
  items: SpaceRowView[];
  emptyText: string;
  selectedId?: string | null;
  actions?: (space: SpaceRowView) => React.ReactNode;
  onSelect?: (space: SpaceRowView) => void;
}

/** 收起式分组（两组语义同口径；aria-expanded 供组件测试断言）。 */
function SpaceGroup({ title, items, emptyText, selectedId, actions, onSelect }: SpaceGroupProps) {
  const [open, setOpen] = useState(true);
  return (
    <section aria-label={title} className="uw-ws-group">
      <div className="uw-ws-group-head">
        <Button
          type="text"
          size="small"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          icon={open ? <CaretDownOutlined /> : <CaretRightOutlined />}
        >
          {title}
        </Button>
        <span className="uw-ws-count">{items.length}</span>
      </div>
      {open &&
        (items.length > 0 ? (
          items.map((space) => (
            <div
              key={space.id}
              className={`uw-ws-row${selectedId === space.id ? " uw-ws-row-selected" : ""}`}
            >
              <Button
                type="text"
                size="small"
                className="uw-ws-name"
                onClick={() => onSelect?.(space)}
              >
                {space.name}
              </Button>
              {actions && <div className="uw-ws-row-actions">{actions(space)}</div>}
            </div>
          ))
        ) : (
          <Typography.Text type="secondary" className="uw-ws-empty-text">
            {emptyText}
          </Typography.Text>
        ))}
    </section>
  );
}

function parseFolders(
  result: { status: number; body: Record<string, unknown> },
): FolderRowView[] {
  if (result.status !== 200 || !Array.isArray(result.body.folders)) return [];
  return result.body.folders
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .map(
      (row): FolderRowView => ({
        id: String(row.id ?? ""),
        real_path: String(row.real_path ?? ""),
        alias: typeof row.alias === "string" ? row.alias : null,
        mode: String(row.mode ?? "readwrite"),
        is_primary: row.is_primary === true,
        available: row.available !== false,
      }),
    )
    .filter((row) => row.id !== "");
}

function parseMemories(
  result: { status: number; body: Record<string, unknown> },
): MemoryEntryView[] {
  if (result.status !== 200 || !Array.isArray(result.body.memories)) return [];
  return result.body.memories
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .map(
      (row): MemoryEntryView => ({
        id: String(row.id ?? ""),
        kind: row.kind === "digest" ? "digest" : "daily",
        title: String(row.title ?? row.id ?? ""),
        content: String(row.content ?? ""),
        updated_at: String(row.updated_at ?? ""),
      }),
    )
    .filter((row) => row.id !== "");
}

/** 空间文件夹绑定面板（T-a03；US-CLI-12/13/15；绑定/设主/解绑）。 */
function FolderPanel({ space }: { space: SpaceRowView }) {
  const queryClient = useQueryClient();
  const [pathDraft, setPathDraft] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const foldersKey = ["space-folders", space.id];
  const { data: result } = useQuery({
    queryKey: foldersKey,
    queryFn: () => window.uwork.workspace.folders(space.id),
  });
  const folders = result === undefined ? [] : parseFolders(result);
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: foldersKey });

  const bindFolder = useMutation({
    mutationFn: (input: { path: string; confirmed: boolean }) =>
      window.uwork.workspace.bindFolder(space.id, input.path, input.confirmed),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("文件夹已绑定");
        setPathDraft("");
        void invalidate();
      } else {
        message.error(detailOf(outcome));
      }
    },
  });
  const setPrimary = useMutation({
    mutationFn: (folderId: string) => window.uwork.workspace.setPrimary(space.id, folderId),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("已设为主文件夹（新会话执行根变更，§8.3）");
        void invalidate();
      } else {
        message.error(detailOf(outcome));
      }
    },
  });
  const unbind = useMutation({
    mutationFn: (folderId: string) => window.uwork.workspace.unbind(space.id, folderId),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("已解绑（磁盘文件保留）");
        void invalidate();
      } else {
        message.error(detailOf(outcome));
      }
    },
  });

  return (
    <section aria-label={`${space.name} 文件夹`} className="uw-ws-panel">
      <Typography.Text strong>「{space.name}」绑定文件夹</Typography.Text>
      {folders.length > 0 ? (
        <List
          size="small"
          dataSource={folders}
          renderItem={(folder) => (
            <List.Item
              key={folder.id}
              actions={[
                folder.is_primary ? (
                  <Tag key="primary" className="uw-tag-primary">
                    主文件夹
                  </Tag>
                ) : (
                  <Button
                    key="set-primary"
                    type="link"
                    size="small"
                    onClick={() => setPrimary.mutate(folder.id)}
                  >
                    设为主
                  </Button>
                ),
                <Button
                  key="unbind"
                  type="link"
                  size="small"
                  danger
                  onClick={() => unbind.mutate(folder.id)}
                >
                  解绑
                </Button>,
              ]}
            >
              <Space size="small">
                {folder.real_path}
                {!folder.available && <Tag className="uw-tag-error">已失效</Tag>}
              </Space>
            </List.Item>
          )}
        />
      ) : (
        <Typography.Text type="secondary" style={{ display: "block", marginTop: 8 }}>
          暂无绑定文件夹；无绑定时新会话执行根回落账号层空间目录（§8.2）。
        </Typography.Text>
      )}
      <Space.Compact style={{ marginTop: 12, width: 360 }}>
        <Input
          placeholder="本机目录绝对路径"
          value={pathDraft}
          onChange={(event) => setPathDraft(event.target.value)}
          aria-label="绑定目录路径"
        />
        <Button
          type="primary"
          loading={bindFolder.isPending}
          disabled={!pathDraft.trim()}
          onClick={() => bindFolder.mutate({ path: pathDraft.trim(), confirmed })}
        >
          绑定文件夹
        </Button>
      </Space.Compact>
      <Checkbox
        style={{ display: "block", marginTop: 8 }}
        checked={confirmed}
        onChange={(event) => setConfirmed(event.target.checked)}
      >
        网络盘/可移动盘已知晓路径可能失效
      </Checkbox>
    </section>
  );
}

/** 记忆面板（T-a06；US-CLI-21）：记忆卡片＋立即整理；不暴露记忆库物理路径。 */
function MemoryPanel({ space }: { space: SpaceRowView }) {
  const queryClient = useQueryClient();
  const memoriesKey = ["space-memories", space.id];
  const { data: result } = useQuery({
    queryKey: memoriesKey,
    queryFn: () => window.uwork.workspace.memories(space.id),
  });
  const memories = result === undefined ? [] : parseMemories(result);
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
  });

  return (
    <section aria-label={`${space.name} 记忆`} className="uw-ws-panel">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Typography.Text strong>「{space.name}」记忆</Typography.Text>
        <Button
          size="small"
          icon={<ThunderboltOutlined />}
          loading={dream.isPending}
          onClick={() => dream.mutate()}
        >
          立即整理记忆
        </Button>
      </div>
      {memories.length > 0 ? (
        <List
          size="small"
          dataSource={memories}
          renderItem={(entry) => (
            <List.Item
              key={entry.id}
              actions={[
                <Button
                  key="delete"
                  type="link"
                  size="small"
                  danger
                  onClick={() => remove.mutate(entry.id)}
                >
                  删除
                </Button>,
              ]}
            >
              <Space size="small" direction="vertical">
                <Space size="small">
                  <Tag className={entry.kind === "digest" ? "uw-tag-gold" : "uw-tag-success"}>
                    {entry.kind === "digest" ? "整理产物" : "会话记忆"}
                  </Tag>
                  <Typography.Text strong>{entry.title}</Typography.Text>
                </Space>
                <Typography.Text type="secondary" className="uw-memory-content">
                  {entry.content}
                </Typography.Text>
              </Space>
            </List.Item>
          )}
        />
      ) : (
        <Typography.Text type="secondary" style={{ display: "block", marginTop: 8 }}>
          暂无记忆条目；会话回写与整理产物将在此展示。
        </Typography.Text>
      )}
    </section>
  );
}

export function Workspace() {
  const queryClient = useQueryClient();
  const startDraft = useChatDraft();
  const [creating, setCreating] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  // 侧栏空间行「管理」入口携带 ?space= 预选目标空间（US-CLI-16 空间管理入口迁移）
  const [searchParams] = useSearchParams();
  const focusSpace = searchParams.get("space");
  const effectiveSelectedId = focusSpace ?? selectedSpaceId;

  const { data: result } = useQuery({
    queryKey: SPACES_QUERY_KEY,
    queryFn: () => window.uwork.workspace.list(),
  });
  const spaces = result === undefined ? [] : parseSpaces(result);
  const bySession = spaces.filter((space) => space.kind === "default"); // 上组：平铺
  const custom = spaces.filter((space) => space.kind === "normal"); // 下组
  const selectedSpace =
    spaces.find((space) => space.id === effectiveSelectedId) ?? null;

  // 空间变更（建/改名/归档/迁移）后同步刷新侧栏两组列表（同一数据面）
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: SPACES_QUERY_KEY });
    invalidateSidebar(queryClient);
  };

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
      window.uwork.workspace.update(input.id, { name: input.name }),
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

  // BV-2 组件半边：组织 member 隐藏迁移入口（内核闸门 SPACE_MIGRATE_FORBIDDEN 双层）
  const { data: orgMe } = useQuery({
    queryKey: ["org-me-workspace"],
    staleTime: 60_000,
    queryFn: () => window.uwork.org.me(),
  });
  const orgMeBody = (orgMe?.body ?? {}) as {
    role?: string;
    organization_id?: string;
  };
  const isOrgMember =
    orgMeBody.role === "member" && orgMeBody.organization_id != null;
  const [migrateOpen, setMigrateOpen] = useState(false);
  const [migrateSession, setMigrateSession] = useState("");
  const [migrateTarget, setMigrateTarget] = useState<string | null>(null);
  const { data: migrateSessions, isPending: sessionsPending, error: sessionsError } = useQuery({
    queryKey: ["workspace-migrate-sessions"],
    enabled: migrateOpen,
    queryFn: async () => {
      const result = await window.uwork.chat.listSessions();
      if (result.status !== 200) throw new Error(result.detail ?? "会话列表不可用");
      return result;
    },
  });
  const sessionOptions = [
    ...(migrateSessions?.by_session ?? []),
    ...(migrateSessions?.spaces ?? []).flatMap((space) => space.sessions),
  ].map((session) => ({
    value: session.session_id,
    label: session.name || "未命名会话",
    disabled: session.status !== "idle",
    title: session.status !== "idle" ? "仅空闲会话可迁移" : undefined,
  }));
  const migrateCall = useMutation({
    mutationFn: (input: { sessionId: string; target: string }) =>
      window.uwork.workspace.migrate(input.sessionId, input.target),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("会话已迁移");
        setMigrateOpen(false);
        setMigrateSession("");
        setMigrateTarget(null);
      } else {
        message.error(detailOf(outcome));
      }
    },
  });

  const customActions = (space: SpaceRowView) => (
    <Space size="small">
      <Button
        type="link"
        size="small"
        data-testid={`enter-chat-${space.id}`}
        onClick={() => void startDraft({ spaceId: space.id })}
      >
        进入会话
      </Button>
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
      {!isOrgMember && (
        <Button
          type="link"
          size="small"
          data-testid={`migrate-entry-${space.id}`}
          onClick={() => {
            setMigrateTarget(space.id);
            setMigrateSession("");
            setMigrateOpen(true);
          }}
        >
          迁移会话到此空间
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
    <div className="uw-ws">
      <aside className="uw-ws-side">
        <div className="uw-ws-side-head">
          <span className="uw-ws-side-title">工作空间</span>
          {/* H-4：页头进入会话（不绑定空间） */}
          <Button
            type="primary"
            size="small"
            data-testid="enter-chat-header"
            onClick={() => void startDraft()}
          >
            进入会话
          </Button>
        </div>
        <div className="uw-ws-side-scroll">
          <SpaceGroup
            title="按会话"
            items={bySession}
            emptyText="暂无按会话默认空间"
            selectedId={selectedSpaceId}
            onSelect={(space) => setSelectedSpaceId(space.id)}
          />
          <SpaceGroup
            title="自定义空间"
            items={custom}
            emptyText="暂无自定义空间"
            selectedId={selectedSpaceId}
            actions={customActions}
            onSelect={(space) => setSelectedSpaceId(space.id)}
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
            <Space.Compact style={{ marginTop: 16, width: "100%" }}>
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
      </aside>
      <div className="uw-ws-detail">
        {selectedSpace !== null ? (
          <div className="uw-ws-detail-inner">
            <FolderPanel space={selectedSpace} />
            <MemoryPanel space={selectedSpace} />
          </div>
        ) : (
          <div className="uw-ws-detail-empty">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="选择左侧空间，查看绑定文件夹与记忆"
            />
          </div>
        )}
      </div>
      <Modal
        title="迁移会话到其他空间"
        open={migrateOpen}
        onOk={() =>
          migrateCall.mutate({
            sessionId: migrateSession,
            target: migrateTarget ?? "",
          })
        }
        onCancel={() => setMigrateOpen(false)}
        okText="迁移"
        okButtonProps={{ disabled: migrateSession === "" || migrateTarget === null || sessionsPending }}
      >
        <Space direction="vertical" style={{ width: "100%" }}>
          <Select
            aria-label="迁移会话"
            placeholder={sessionsPending ? "会话加载中…" : "选择空闲会话"}
            value={migrateSession || undefined}
            options={sessionOptions}
            onChange={setMigrateSession}
            loading={sessionsPending}
            status={sessionsError ? "error" : undefined}
            notFoundContent={sessionsError ? "会话列表加载失败" : "暂无可迁移会话"}
          />
          {sessionsError !== null && (
            <Typography.Text type="danger">会话列表加载失败，请关闭后重试</Typography.Text>
          )}
          <Typography.Text type="secondary">
            目标空间：{custom.find((sp) => sp.id === migrateTarget)?.name ?? migrateTarget ?? "—"}
          </Typography.Text>
          <Typography.Text type="secondary">
            空闲会话可迁移；记忆不随迁（§8.3）；组织空间间迁移需管理员。
          </Typography.Text>
        </Space>
      </Modal>
    </div>
  );
}
