import { ThunderboltOutlined } from "@ant-design/icons";
import { XMarkdown } from "@ant-design/x-markdown";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Modal, Radio, Tag, Typography } from "antd";
import { useEffect, useState } from "react";
import { useAuthStore } from "../../authStore";
import {
  detailOf,
  type MemoryCategory,
  type MemoryDigestCategory,
  type MemoryEntryView,
  type SpaceRowView,
} from "../../api";
import { CreateWorkspaceModal } from "../../components/CreateWorkspaceModal";
import { SettingsEmpty } from "../../components/settings/SettingsLayout";
import { IconChevronDown, IconChevronRight } from "../../components/ui/ChevronIcon";
import { DangerButton } from "../../components/ui/DangerButton";
import { WorkspaceIcon } from "../../components/WorkspaceIcon";
import { formatDateTime } from "../../format/datetime";
import { markdownConfig, markdownStreaming } from "../chat/markdownConfig";
import { accountKey } from "../../queries/keys";
import {
  MemoryCallError,
  useCreateMemory,
  useDeleteMemory,
  useMemories,
  useMemoryEntry,
  useSaveMemory,
  useWorkspaces,
} from "../../queries/workspace";

const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  personal: "个人偏好",
  procedure: "流程手册",
  wiki: "知识",
  daily: "会话记忆",
};

const CATEGORY_ORDER: MemoryCategory[] = ["personal", "procedure", "wiki", "daily"];

const CATEGORY_EMPTY: Record<MemoryCategory, string> = {
  personal: "暂无个人偏好记忆，整理后可生成",
  procedure: "暂无流程手册记忆",
  wiki: "暂无知识记忆",
  daily: "暂无会话记忆",
};

const DIGEST_CATEGORY_OPTIONS: Array<{ value: MemoryDigestCategory; label: string }> = [
  { value: "personal", label: "个人偏好" },
  { value: "procedure", label: "流程手册" },
  { value: "wiki", label: "知识" },
];

const NO_ENTRIES: MemoryEntryView[] = [];

const INITIAL_EXPANDED: Record<MemoryCategory, boolean> = {
  personal: true,
  procedure: false,
  wiki: false,
  daily: false,
};

interface CreateDraft {
  category: MemoryDigestCategory;
  title: string;
  description: string;
  content: string;
}

const EMPTY_CREATE_DRAFT: CreateDraft = {
  category: "personal",
  title: "",
  description: "",
  content: "",
};

type PendingSwitch =
  | { kind: "entry"; id: string }
  | { kind: "space"; id: string }
  | { kind: "create" };

/** 阅读态与复制只展示正文：剥离 frontmatter 头。 */
function stripFrontmatter(content: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(content);
  const body = match === null ? content : content.slice(match[0].length);
  return body.replace(/^\r?\n+/, "");
}

export function MemoryPage() {
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const { data, isPending, error, refetch } = useWorkspaces();
  const spaces = (data ?? []).filter((space) => space.kind === "normal");
  const selected = spaces.find((space) => space.id === selectedSpaceId) ?? spaces[0] ?? null;

  if (isPending) {
    return (
      <div className="uw-settings-split">
        <aside className="uw-settings-split-side">
          <Typography.Text type="secondary">工作空间加载中…</Typography.Text>
        </aside>
        <div className="uw-settings-split-main">
          <Typography.Text type="secondary">记忆加载中…</Typography.Text>
        </div>
      </div>
    );
  }

  if (error !== null) {
    return (
      <div className="uw-settings-split">
        <aside className="uw-settings-split-side">
          <div className="uw-ws-query-error" role="status">
            <span>工作空间加载失败</span>
            <Button size="small" onClick={() => void refetch()}>重试</Button>
          </div>
        </aside>
        <div className="uw-settings-split-main">
          <Typography.Text type="secondary">工作空间暂不可用</Typography.Text>
        </div>
      </div>
    );
  }

  if (selected === null) {
    return (
      <div className="uw-settings-empty">
        <SettingsEmpty
          action={<Button type="primary" onClick={() => setCreateOpen(true)}>新建工作空间</Button>}
        >
          还没有自定义工作空间
        </SettingsEmpty>
        <CreateWorkspaceModal
          open={createOpen}
          onCancel={() => setCreateOpen(false)}
          onCreated={(spaceId) => {
            setCreateOpen(false);
            setSelectedSpaceId(spaceId);
            void refetch();
          }}
        />
      </div>
    );
  }

  return (
    <MemorySpaceLayout
      key={selected.id}
      space={selected}
      spaces={spaces}
      onSelectSpace={setSelectedSpaceId}
    />
  );
}

function MemorySpaceLayout({
  space,
  spaces,
  onSelectSpace,
}: {
  space: SpaceRowView;
  spaces: SpaceRowView[];
  onSelectSpace: (spaceId: string) => void;
}) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const memoriesQuery = useMemories(space.id);
  const entries = memoriesQuery.data ?? NO_ENTRIES;
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const selectedEntry = entries.find((entry) => entry.id === selectedEntryId) ?? null;
  const entryQuery = useMemoryEntry(space.id, selectedEntry?.id ?? null);
  const createMemory = useCreateMemory(space.id);
  const saveMemory = useSaveMemory(space.id);
  const deleteMemory = useDeleteMemory(space.id);

  const [expanded, setExpanded] = useState<Record<MemoryCategory, boolean>>(INITIAL_EXPANDED);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState("");
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createDraft, setCreateDraft] = useState<CreateDraft>(EMPTY_CREATE_DRAFT);
  const [createError, setCreateError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null);
  const [selectAfterCreate, setSelectAfterCreate] = useState<MemoryDigestCategory | null>(null);

  const detailContent = entryQuery.data?.content;
  const isEditingDirty = editing && detailContent !== undefined && editDraft !== detailContent;

  useEffect(() => {
    if (memoriesQuery.isPending || memoriesQuery.isFetching || memoriesQuery.error !== null) return;
    if (selectAfterCreate !== null) {
      const created = entries.find((entry) => entry.category === selectAfterCreate);
      if (created !== undefined) {
        setSelectedEntryId(created.id);
        setSelectAfterCreate(null);
        return;
      }
    }
    if (selectedEntryId !== null && entries.some((entry) => entry.id === selectedEntryId)) return;
    const personal = entries.find((entry) => entry.category === "personal");
    setSelectedEntryId(personal?.id ?? entries[0]?.id ?? null);
  }, [
    entries,
    memoriesQuery.error,
    memoriesQuery.isFetching,
    memoriesQuery.isPending,
    selectAfterCreate,
    selectedEntryId,
  ]);

  const dreamMutation = useMutation({
    mutationFn: () => window.uwork.workspace.dream(space.id),
    onSuccess: async (outcome) => {
      if (outcome.status !== 200) {
        message.error(detailOf(outcome) || "记忆整理失败，请重试");
        return;
      }
      if (outcome.body.ran === true) {
        message.success("记忆整理已触发");
        await queryClient.invalidateQueries({
          queryKey: accountKey(accountId, "memories", space.id),
        });
      } else {
        message.info(
          typeof outcome.body.reason === "string" ? outcome.body.reason : "本次未触发整理",
        );
      }
    },
    onError: () => message.error("记忆整理失败，请重试"),
  });

  const selectEntryNow = (entryId: string) => {
    setSelectedEntryId(entryId);
    setEditing(false);
    setEditDraft("");
    setConflictMessage(null);
    setEditError(null);
    setCreating(false);
    setCreateError(null);
    setNotice(null);
  };

  const startEdit = () => {
    if (entryQuery.data === undefined) return;
    setEditDraft(entryQuery.data.content);
    setConflictMessage(null);
    setEditError(null);
    setNotice(null);
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
    setEditDraft("");
    setConflictMessage(null);
    setEditError(null);
  };

  const startCreate = () => {
    setCreating(true);
    setCreateDraft(EMPTY_CREATE_DRAFT);
    setCreateError(null);
    setEditing(false);
    setEditDraft("");
    setConflictMessage(null);
    setEditError(null);
    setNotice(null);
  };

  const cancelCreate = () => {
    setCreating(false);
    setCreateDraft(EMPTY_CREATE_DRAFT);
    setCreateError(null);
  };

  const requestSelectEntry = (entryId: string) => {
    if (entryId === selectedEntryId) return;
    if (isEditingDirty) {
      setPendingSwitch({ kind: "entry", id: entryId });
      return;
    }
    selectEntryNow(entryId);
  };

  const requestSwitchSpace = (spaceId: string) => {
    if (spaceId === space.id) return;
    if (isEditingDirty) {
      setPendingSwitch({ kind: "space", id: spaceId });
      return;
    }
    onSelectSpace(spaceId);
  };

  const requestCreate = () => {
    if (isEditingDirty) {
      setPendingSwitch({ kind: "create" });
      return;
    }
    startCreate();
  };

  const submitEdit = async () => {
    if (entryQuery.data === undefined) return;
    setConflictMessage(null);
    setEditError(null);
    setNotice(null);
    try {
      const result = await saveMemory.mutateAsync({
        id: entryQuery.data.id,
        content: editDraft,
        baseMtime: entryQuery.data.mtime,
      });
      setEditing(false);
      setEditDraft("");
      message.success("记忆已保存");
      if (!result.indexUpdated) {
        setNotice(`已保存，但检索索引更新未完成：${result.indexError ?? "请稍后重试"}`);
      }
    } catch (caught) {
      if (caught instanceof MemoryCallError && caught.status === 409) {
        setConflictMessage("该记忆已被更新，请重新加载");
        return;
      }
      setEditError(caught instanceof Error && caught.message !== "" ? caught.message : "记忆保存失败，请重试");
    }
  };

  const reloadConflict = async () => {
    const refreshed = await entryQuery.refetch();
    if (refreshed.data !== undefined) {
      setEditDraft(refreshed.data.content);
      setConflictMessage(null);
    }
  };

  const submitCreate = async () => {
    const title = createDraft.title.trim();
    const description = createDraft.description.trim();
    const category = createDraft.category;
    if (title === "" || createDraft.content.trim() === "") {
      setCreateError("请填写标题与正文");
      return;
    }
    setCreateError(null);
    setNotice(null);
    try {
      const result = await createMemory.mutateAsync({
        category,
        title,
        content: createDraft.content,
        ...(description === "" ? {} : { description }),
      });
      setCreating(false);
      setCreateDraft(EMPTY_CREATE_DRAFT);
      message.success("记忆已创建");
      if (!result.indexUpdated) {
        setNotice(`已创建，但检索索引更新未完成：${result.indexError ?? "请稍后重试"}`);
      }
      setSelectAfterCreate(category);
    } catch (caught) {
      setCreateError(caught instanceof Error && caught.message !== "" ? caught.message : "记忆创建失败，请重试");
    }
  };

  const removeSelectedEntry = async () => {
    if (selectedEntry === null) return;
    setNotice(null);
    try {
      const result = await deleteMemory.mutateAsync(selectedEntry.id);
      message.success("记忆条目已删除");
      if (!result.indexUpdated) {
        setNotice(`已删除，但检索索引更新未完成：${result.indexError ?? "请稍后重试"}`);
      }
    } catch (caught) {
      message.error(
        caught instanceof Error && caught.message !== "" ? caught.message : "记忆条目删除失败，请重试",
      );
    }
  };

  const copySelectedBody = () => {
    if (entryQuery.data === undefined) return;
    const body = stripFrontmatter(entryQuery.data.content);
    if (typeof navigator !== "undefined" && navigator.clipboard !== undefined) {
      void navigator.clipboard.writeText(body).then(
        () => message.success("已复制"),
        () => message.error("复制失败，请重试"),
      );
    }
  };

  const toggleCategory = (category: MemoryCategory) => {
    setExpanded((current) => ({ ...current, [category]: !current[category] }));
  };

  const entriesOf = (category: MemoryCategory) =>
    entries.filter((entry) => entry.category === category);

  const dailyGroups = new Map<string, MemoryEntryView[]>();
  for (const entry of entriesOf("daily")) {
    const key = entry.date ?? "";
    const group = dailyGroups.get(key);
    if (group !== undefined) group.push(entry);
    else dailyGroups.set(key, [entry]);
  }
  const dailyDates = Array.from(dailyGroups.keys()).sort((a, b) => b.localeCompare(a));

  const renderEntryButtons = (rows: MemoryEntryView[]) =>
    rows.map((entry) => (
      <button
        key={entry.id}
        type="button"
        className={`uw-memory-entry${selectedEntryId === entry.id ? " uw-memory-entry-active" : ""}`}
        aria-current={selectedEntryId === entry.id ? "true" : undefined}
        title={entry.title}
        onClick={() => requestSelectEntry(entry.id)}
      >
        <span className="uw-memory-entry-title">{entry.title}</span>
      </button>
    ));

  const memoryError = (
    <div className="uw-ws-query-error" role="status">
      <span>记忆加载失败</span>
      <Button size="small" onClick={() => void memoriesQuery.refetch()}>重试</Button>
    </div>
  );

  const renderDetail = () => {
    if (memoriesQuery.isPending) {
      return <Typography.Text type="secondary">记忆加载中…</Typography.Text>;
    }
    if (memoriesQuery.error !== null) return memoryError;
    if (entries.length === 0) return <SettingsEmpty>该空间暂无记忆</SettingsEmpty>;
    if (selectedEntry === null) {
      return <Typography.Text type="secondary">选择一条记忆查看详情</Typography.Text>;
    }
    if (entryQuery.isPending) {
      return <Typography.Text type="secondary">记忆加载中…</Typography.Text>;
    }
    if (entryQuery.error !== null) {
      return (
        <div className="uw-ws-query-error" role="status">
          <span>记忆加载失败</span>
          <Button size="small" onClick={() => void entryQuery.refetch()}>重试</Button>
        </div>
      );
    }
    const detail = entryQuery.data;
    if (detail === undefined) return null;
    return (
      <section className="uw-memory-detail" aria-label="记忆详情">
        <div className="uw-memory-detail-head">
          <div className="uw-memory-detail-title-row">
            <Typography.Title level={5} className="uw-memory-detail-title">
              {detail.title}
            </Typography.Title>
            <div className="uw-memory-detail-meta">
              <Tag>{CATEGORY_LABELS[detail.category]}</Tag>
              {detail.category === "daily" && detail.date !== null && (
                <Typography.Text type="secondary">{detail.date}</Typography.Text>
              )}
            </div>
          </div>
          <div className="uw-memory-detail-actions">
            <Button type="link" size="small" onClick={copySelectedBody}>复制</Button>
            <Button type="link" size="small" onClick={startEdit}>编辑</Button>
            <DangerButton
              type="link"
              size="small"
              confirmTitle="确认删除记忆条目"
              confirmDescription="删除后该条记忆不再参与后续检索，且无法恢复。"
              okText="删除"
              loading={deleteMemory.isPending}
              onConfirm={removeSelectedEntry}
            >
              删除
            </DangerButton>
          </div>
        </div>
        <Typography.Text type="secondary">更新于 {formatDateTime(detail.updated_at)}</Typography.Text>
        <div className="uw-memory-detail-body">
          <XMarkdown
            {...markdownConfig}
            content={stripFrontmatter(detail.content)}
            streaming={markdownStreaming(false)}
          />
        </div>
      </section>
    );
  };

  const renderEdit = () => (
    <section className="uw-memory-detail" aria-label="编辑记忆">
      <div className="uw-memory-detail-head">
        <Typography.Title level={5} className="uw-memory-detail-title">编辑记忆</Typography.Title>
        <div className="uw-memory-detail-actions">
          <Button size="small" type="primary" loading={saveMemory.isPending}
            onClick={() => void submitEdit()}>保存</Button>
          <Button size="small" onClick={cancelEdit}>取消</Button>
        </div>
      </div>
      {conflictMessage !== null && (
        <div className="uw-ws-confirm-row" role="alert">
          <span>{conflictMessage}</span>
          <Button size="small" onClick={() => void reloadConflict()}>重新加载</Button>
        </div>
      )}
      {editError !== null && (
        <div className="uw-ws-query-error" role="alert">{editError}</div>
      )}
      <Input.TextArea
        aria-label="记忆原文"
        className="uw-memory-editor"
        autoSize={{ minRows: 14 }}
        value={editDraft}
        onChange={(event) => setEditDraft(event.target.value)}
      />
    </section>
  );

  const renderCreate = () => (
    <section className="uw-memory-detail" aria-label="新建记忆">
      <div className="uw-memory-detail-head">
        <Typography.Title level={5} className="uw-memory-detail-title">新建记忆</Typography.Title>
        <div className="uw-memory-detail-actions">
          <Button size="small" type="primary" loading={createMemory.isPending}
            onClick={() => void submitCreate()}>创建</Button>
          <Button size="small" onClick={cancelCreate}>取消</Button>
        </div>
      </div>
      {createError !== null && (
        <div className="uw-ws-query-error" role="alert">{createError}</div>
      )}
      <div className="uw-memory-form">
        <div className="uw-memory-field">
          <Typography.Text type="secondary">分类</Typography.Text>
          <Radio.Group
            aria-label="分类"
            optionType="button"
            value={createDraft.category}
            options={DIGEST_CATEGORY_OPTIONS}
            onChange={(event) => {
              const category = event.target.value as MemoryDigestCategory;
              setCreateDraft((draft) => ({ ...draft, category }));
            }}
          />
        </div>
        <label className="uw-memory-field">
          <Typography.Text type="secondary">标题</Typography.Text>
          <Input
            aria-label="标题"
            value={createDraft.title}
            maxLength={60}
            placeholder="输入记忆标题"
            onChange={(event) => setCreateDraft((draft) => ({ ...draft, title: event.target.value }))}
          />
        </label>
        <label className="uw-memory-field">
          <Typography.Text type="secondary">描述</Typography.Text>
          <Input
            aria-label="描述"
            value={createDraft.description}
            placeholder="可选，一句话说明这条记忆"
            onChange={(event) => setCreateDraft((draft) => ({ ...draft, description: event.target.value }))}
          />
        </label>
        <label className="uw-memory-field">
          <Typography.Text type="secondary">正文</Typography.Text>
          <Input.TextArea
            aria-label="正文"
            autoSize={{ minRows: 8 }}
            value={createDraft.content}
            placeholder="输入记忆正文"
            onChange={(event) => setCreateDraft((draft) => ({ ...draft, content: event.target.value }))}
          />
        </label>
      </div>
    </section>
  );

  const rightPanel = creating ? renderCreate() : editing ? renderEdit() : renderDetail();

  return (
    <div className="uw-settings-split">
      <aside className="uw-settings-split-side uw-memory-side">
        <section aria-label="自定义工作空间" className="uw-memory-spaces">
          {spaces.map((item) => (
            <Button
              key={item.id}
              type="text"
              size="small"
              className={`uw-memory-space${item.id === space.id ? " uw-memory-space-active" : ""}`}
              icon={<WorkspaceIcon icon={item.icon} color={item.color} />}
              onClick={() => requestSwitchSpace(item.id)}
            >
              <span className="uw-memory-space-name">{item.name}</span>
            </Button>
          ))}
        </section>
        <section aria-label={`${space.name} 记忆分类`} className="uw-memory-tree">
          <div className="uw-memory-tree-actions">
            <Button size="small" onClick={requestCreate}>新建记忆</Button>
            <Button
              size="small"
              icon={<ThunderboltOutlined />}
              loading={dreamMutation.isPending}
              onClick={() => dreamMutation.mutate()}
            >
              立即整理记忆
            </Button>
          </div>
          {memoriesQuery.isPending ? (
            <Typography.Text type="secondary">记忆加载中…</Typography.Text>
          ) : memoriesQuery.error !== null ? (
            <Typography.Text type="secondary">记忆暂不可用</Typography.Text>
          ) : (
            <div className="uw-memory-categories">
              {CATEGORY_ORDER.map((category) => {
                const open = expanded[category];
                const rows = entriesOf(category);
                return (
                  <section key={category} className="uw-memory-cat">
                    <div className="uw-memory-cat-head">
                      <Button
                        type="text"
                        size="small"
                        className="uw-memory-cat-toggle"
                        aria-expanded={open}
                        onClick={() => toggleCategory(category)}
                      >
                        {open
                          ? <IconChevronDown size={14} />
                          : <IconChevronRight size={14} />}
                        <span className="uw-memory-cat-label">{CATEGORY_LABELS[category]}</span>
                        <span className="uw-memory-cat-count">{rows.length}</span>
                      </Button>
                    </div>
                    {open && (rows.length === 0 ? (
                      <Typography.Text type="secondary" className="uw-memory-cat-empty">
                        {CATEGORY_EMPTY[category]}
                      </Typography.Text>
                    ) : category === "daily" ? (
                      <div className="uw-memory-daily-groups">
                        {dailyDates.map((day) => (
                          <div key={day} className="uw-memory-daily-group">
                            <Typography.Text type="secondary" className="uw-memory-daily-date">
                              {day === "" ? "未标注日期" : day}
                            </Typography.Text>
                            {renderEntryButtons(dailyGroups.get(day) ?? [])}
                          </div>
                        ))}
                      </div>
                    ) : (
                      renderEntryButtons(rows)
                    ))}
                  </section>
                );
              })}
            </div>
          )}
        </section>
      </aside>
      <div className="uw-settings-split-main uw-memory-main">
        {notice !== null && (
          <div className="uw-memory-notice" role="status">{notice}</div>
        )}
        {rightPanel}
      </div>
      <Modal
        open={pendingSwitch !== null}
        title="放弃未保存的修改？"
        okText="放弃修改"
        cancelText="取消"
        onCancel={() => setPendingSwitch(null)}
        onOk={() => {
          const target = pendingSwitch;
          setPendingSwitch(null);
          if (target === null) return;
          if (target.kind === "entry") selectEntryNow(target.id);
          else if (target.kind === "space") onSelectSpace(target.id);
          else startCreate();
        }}
      >
        当前编辑内容尚未保存，切换后修改将丢失。
      </Modal>
    </div>
  );
}
