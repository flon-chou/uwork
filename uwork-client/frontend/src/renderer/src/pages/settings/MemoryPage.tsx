import { EllipsisOutlined } from "@ant-design/icons";
import { XMarkdown } from "@ant-design/x-markdown";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  App,
  Button,
  Dropdown,
  Input,
  Modal,
  Radio,
  Tag,
  Typography,
  type MenuProps,
} from "antd";
import { useCallback, useEffect, useState } from "react";
import { useAuthStore } from "../../authStore";
import {
  detailOf,
  type MemoryCategory,
  type MemoryDigestCategory,
  type MemoryEntryView,
} from "../../api";
import { SettingsEmpty } from "../../components/settings/SettingsLayout";
import { IconChevronDown, IconChevronRight } from "../../components/ui/ChevronIcon";
import { DangerButton } from "../../components/ui/DangerButton";
import { WorkspaceIcon } from "../../components/WorkspaceIcon";
import { formatDateTime } from "../../format/datetime";
import { markdownConfig, markdownStreaming } from "../chat/markdownConfig";
import { accountKey } from "../../queries/keys";
import {
  MemoryCallError,
  useClearMemories,
  useCreateMemory,
  useDeleteMemory,
  useMemories,
  useMemoryEntry,
  useSaveMemory,
  useWorkspaces,
} from "../../queries/workspace";

const DEFAULT_SCOPE_ID = "default";
const DEFAULT_SCOPE_NAME = "默认对话";

const CATEGORY_ORDER: MemoryCategory[] = ["personal", "procedure", "wiki", "daily"];

const LONG_TERM_CATEGORIES: MemoryCategory[] = ["personal", "procedure", "wiki"];

const INITIAL_EXPANDED: Record<MemoryCategory, boolean> = {
  personal: true,
  procedure: true,
  wiki: true,
  daily: false,
};

const NO_ENTRIES: MemoryEntryView[] = [];

interface MemoryScope {
  id: string;
  name: string;
  isDefault: boolean;
  icon: string | null;
  color: string | null;
}

const DEFAULT_SCOPE: MemoryScope = {
  id: DEFAULT_SCOPE_ID,
  name: DEFAULT_SCOPE_NAME,
  isDefault: true,
  icon: null,
  color: null,
};

function categoryLabel(category: MemoryCategory, isDefault: boolean): string {
  if (category === "personal") return isDefault ? "对话约定" : "空间约定";
  if (category === "procedure") return "操作流程";
  if (category === "wiki") return "知识摘录";
  return "会话记录";
}

function pickDefaultEntry(entries: MemoryEntryView[]): MemoryEntryView | null {
  for (const category of LONG_TERM_CATEGORIES) {
    const first = entries.find((entry) => entry.category === category);
    if (first !== undefined) return first;
  }
  if (entries.length === 0) return null;
  const sorted = [...entries].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return sorted[0] ?? null;
}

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
  | { kind: "scope"; id: string; create?: boolean }
  | { kind: "create" };

/** 阅读态与复制只展示正文：剥离 frontmatter 头。 */
function stripFrontmatter(content: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(content);
  const body = match === null ? content : content.slice(match[0].length);
  return body.replace(/^\r?\n+/, "");
}

export function MemoryPage() {
  const [selectedScopeId, setSelectedScopeId] = useState<string>(DEFAULT_SCOPE_ID);
  const [pendingCreateScopeId, setPendingCreateScopeId] = useState<string | null>(null);
  const { data, isPending, error, refetch } = useWorkspaces();
  const requestScopeCreate = useCallback((scopeId: string) => {
    setSelectedScopeId(scopeId);
    setPendingCreateScopeId(scopeId);
  }, []);
  const consumePendingCreate = useCallback(() => setPendingCreateScopeId(null), []);
  const scopes: MemoryScope[] = [
    DEFAULT_SCOPE,
    ...(data ?? [])
      .filter((space) => space.kind === "normal")
      .map((space) => ({
        id: space.id,
        name: space.name,
        isDefault: false,
        icon: space.icon,
        color: space.color,
      })),
  ];
  const selected = scopes.find((scope) => scope.id === selectedScopeId) ?? DEFAULT_SCOPE;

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

  return (
    <MemoryScopeLayout
      key={selected.id}
      scope={selected}
      scopes={scopes}
      pendingCreate={pendingCreateScopeId === selected.id}
      onSelectScope={setSelectedScopeId}
      onRequestCreateScope={requestScopeCreate}
      onPendingCreateConsumed={consumePendingCreate}
    />
  );
}

function MemoryScopeLayout({
  scope,
  scopes,
  pendingCreate,
  onSelectScope,
  onRequestCreateScope,
  onPendingCreateConsumed,
}: {
  scope: MemoryScope;
  scopes: MemoryScope[];
  pendingCreate: boolean;
  onSelectScope: (scopeId: string) => void;
  onRequestCreateScope: (scopeId: string) => void;
  onPendingCreateConsumed: () => void;
}) {
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const memoriesQuery = useMemories(scope.id);
  const entries = memoriesQuery.data ?? NO_ENTRIES;
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const selectedEntry = entries.find((entry) => entry.id === selectedEntryId) ?? null;
  const entryQuery = useMemoryEntry(scope.id, selectedEntry?.id ?? null);
  const createMemory = useCreateMemory(scope.id);
  const saveMemory = useSaveMemory(scope.id);
  const deleteMemory = useDeleteMemory(scope.id);
  const clearMemories = useClearMemories();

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
    setSelectedEntryId(pickDefaultEntry(entries)?.id ?? null);
  }, [
    entries,
    memoriesQuery.error,
    memoriesQuery.isFetching,
    memoriesQuery.isPending,
    selectAfterCreate,
    selectedEntryId,
  ]);

  const dreamMutation = useMutation({
    mutationFn: (scopeId: string) => window.uwork.workspace.dream(scopeId),
    onSuccess: async (outcome, scopeId) => {
      if (outcome.status !== 200) {
        message.error(detailOf(outcome) || "记忆整理失败，请重试");
        return;
      }
      if (outcome.body.ran === true) {
        message.success("记忆整理已触发");
        await queryClient.invalidateQueries({
          queryKey: accountKey(accountId, "memories", scopeId),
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

  useEffect(() => {
    if (!pendingCreate) return;
    startCreate();
    onPendingCreateConsumed();
  }, [pendingCreate, onPendingCreateConsumed]);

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

  const requestSwitchScope = (scopeId: string) => {
    if (scopeId === scope.id) return;
    if (isEditingDirty) {
      setPendingSwitch({ kind: "scope", id: scopeId });
      return;
    }
    onSelectScope(scopeId);
  };

  const requestCreate = () => {
    if (isEditingDirty) {
      setPendingSwitch({ kind: "create" });
      return;
    }
    startCreate();
  };

  const requestCreateForScope = (scopeId: string) => {
    if (scopeId === scope.id) {
      requestCreate();
      return;
    }
    if (isEditingDirty) {
      setPendingSwitch({ kind: "scope", id: scopeId, create: true });
      return;
    }
    onRequestCreateScope(scopeId);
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

  const requestClearDefaultMemories = async () => {
    setNotice(null);
    try {
      const result = await clearMemories.mutateAsync(DEFAULT_SCOPE_ID);
      if (scope.isDefault) {
        setEditing(false);
        setEditDraft("");
        setConflictMessage(null);
        setEditError(null);
        setCreating(false);
        setCreateDraft(EMPTY_CREATE_DRAFT);
        setCreateError(null);
        setSelectedEntryId(null);
      }
      message.success("默认对话记忆已清空");
      if (!result.indexUpdated) {
        const text = `已清空，但检索索引更新未完成：${result.indexError ?? "请稍后重试"}`;
        if (scope.isDefault) setNotice(text);
        else message.warning(text);
      }
    } catch (caught) {
      message.error(
        caught instanceof Error && caught.message !== "" ? caught.message : "清空默认对话记忆失败，请重试",
      );
    }
  };

  const confirmClearDefaultMemories = () => {
    modal.confirm({
      title: "确认清空默认对话记忆",
      content: "清空后默认对话的全部记忆条目将被删除且无法恢复，后续检索不再命中。",
      okText: "确认清空",
      cancelText: "取消",
      okButtonProps: { danger: true },
      cancelButtonProps: { autoFocus: true },
      onOk: () => requestClearDefaultMemories(),
    });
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

  const visibleCategories = CATEGORY_ORDER.filter((category) => entriesOf(category).length > 0);

  const dailyGroups = new Map<string, MemoryEntryView[]>();
  for (const entry of entriesOf("daily")) {
    const key = entry.date ?? "";
    const group = dailyGroups.get(key);
    if (group !== undefined) group.push(entry);
    else dailyGroups.set(key, [entry]);
  }
  const dailyDates = Array.from(dailyGroups.keys()).sort((a, b) => b.localeCompare(a));

  const digestCategoryOptions: Array<{ value: MemoryDigestCategory; label: string }> = [
    { value: "personal", label: categoryLabel("personal", scope.isDefault) },
    { value: "procedure", label: "操作流程" },
    { value: "wiki", label: "知识摘录" },
  ];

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
    if (entries.length === 0) return <SettingsEmpty>该作用域暂无记忆</SettingsEmpty>;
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
              <Tag>{categoryLabel(detail.category, scope.isDefault)}</Tag>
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
            options={digestCategoryOptions}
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

  const scopeMenuItems = (item: MemoryScope): MenuProps["items"] => [
    { key: "create", label: "新建记忆", onClick: () => requestCreateForScope(item.id) },
    { key: "dream", label: "立即整理记忆", onClick: () => dreamMutation.mutate(item.id) },
    ...(item.isDefault
      ? [
          { type: "divider" as const },
          {
            key: "clear",
            label: "清空默认对话记忆",
            danger: true,
            onClick: confirmClearDefaultMemories,
          },
        ]
      : []),
  ];

  const renderScopeRow = (item: MemoryScope) => {
    const active = item.id === scope.id;
    return (
      <div
        key={item.id}
        className={`uw-memory-scope-row${active ? " uw-memory-scope-row-active" : ""}`}
      >
        <Button
          type="text"
          size="small"
          className="uw-memory-space"
          icon={item.isDefault ? undefined : <WorkspaceIcon icon={item.icon} color={item.color} />}
          onClick={() => requestSwitchScope(item.id)}
        >
          <span className="uw-memory-space-name">{item.name}</span>
        </Button>
        <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items: scopeMenuItems(item) }}>
          <Button
            type="text"
            size="small"
            className="uw-memory-scope-more"
            icon={<EllipsisOutlined />}
            aria-label={`操作 ${item.name}`}
          />
        </Dropdown>
      </div>
    );
  };

  return (
    <div className="uw-settings-split">
      <aside className="uw-settings-split-side uw-memory-side">
        <section aria-label="记忆作用域" className="uw-memory-spaces">
          {renderScopeRow(DEFAULT_SCOPE)}
          <div className="uw-memory-group-label">工作空间</div>
          {scopes.filter((item) => !item.isDefault).map(renderScopeRow)}
        </section>
        <section aria-label={`${scope.name} 记忆分类`} className="uw-memory-tree">
          {memoriesQuery.isPending ? (
            <Typography.Text type="secondary">记忆加载中…</Typography.Text>
          ) : memoriesQuery.error !== null ? (
            <Typography.Text type="secondary">记忆暂不可用</Typography.Text>
          ) : (
            <div className="uw-memory-categories">
              {visibleCategories.map((category) => {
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
                        <span className="uw-memory-cat-label">
                          {categoryLabel(category, scope.isDefault)}
                        </span>
                        {category === "daily" && (
                          <span className="uw-memory-cat-hint">整理原料</span>
                        )}
                        <span className="uw-memory-cat-count">{rows.length}</span>
                      </Button>
                    </div>
                    {open && (category === "daily" ? (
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
          else if (target.kind === "scope") {
            if (target.create === true) onRequestCreateScope(target.id);
            else onSelectScope(target.id);
          } else startCreate();
        }}
      >
        当前编辑内容尚未保存，切换后修改将丢失。
      </Modal>
    </div>
  );
}
