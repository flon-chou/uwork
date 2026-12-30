import { DownOutlined, EllipsisOutlined, SearchOutlined } from "@ant-design/icons";
import { App, Button, Dropdown, Input, Modal, Segmented, Select, Switch, Typography, type MenuProps } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { AutomationTaskView, AutomationTemplateView } from "../../api";
import { QueryState } from "../../components/QueryState";
import { CardGrid } from "../../components/ui/CardGrid";
import { IconClock } from "../../components/ui/ClockIcon";
import {
  AUTOMATION_COPY,
  AUTOMATION_GUIDE_TEXT,
  taskExpired,
  taskStateText,
} from "../../copy/automation";
import { describeError } from "../../copy/errors";
import {
  useAutomationTasks,
  useRemoveAutomationTask,
  useUpdateAutomationTask,
} from "../../queries/automation";
import { AutomationShell } from "./AutomationShell";
import { AutomationTaskDialog } from "./AutomationTaskDialog";
import "./automation.css";

type DialogState =
  | { mode: "create"; template?: AutomationTemplateView }
  | { mode: "edit"; task: AutomationTaskView };

type StatusFilter = "all" | "enabled" | "paused" | "expired";
type SortKey = "updated" | "created" | "next_due";

function statusOf(task: AutomationTaskView): Exclude<StatusFilter, "all"> {
  if (taskExpired(task)) return "expired";
  return task.enabled ? "enabled" : "paused";
}

function TaskCard({
  task,
  onToggle,
  onEdit,
  onHistory,
  onDelete,
}: {
  task: AutomationTaskView;
  onToggle: (task: AutomationTaskView, next: boolean) => void;
  onEdit: (task: AutomationTaskView) => void;
  onHistory: (task: AutomationTaskView) => void;
  onDelete: (task: AutomationTaskView) => void;
}) {
  const menuItems: MenuProps["items"] = [
    { key: "edit", label: AUTOMATION_COPY.edit },
    { key: "history", label: AUTOMATION_COPY.history },
    { type: "divider" },
    { key: "delete", label: AUTOMATION_COPY.delete, danger: true },
  ];
  const onMenuClick: MenuProps["onClick"] = ({ key, domEvent }) => {
    domEvent.stopPropagation();
    if (key === "edit") onEdit(task);
    else if (key === "history") onHistory(task);
    else if (key === "delete") onDelete(task);
  };
  return (
    <div className="uw-automation-card" data-testid="automation-card">
      <div className="uw-automation-card-head">
        <span className="uw-automation-card-icon" aria-hidden="true"><IconClock /></span>
        <span className="uw-automation-card-name" title={task.name}>{task.name}</span>
        <Switch
          size="small"
          checked={task.enabled}
          aria-label={`启用定时任务 ${task.name}`}
          onChange={(next) => onToggle(task, next)}
        />
        <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items: menuItems, onClick: onMenuClick }}>
          <Button
            size="small"
            type="text"
            icon={<EllipsisOutlined />}
            aria-label={`更多操作 ${task.name}`}
          />
        </Dropdown>
      </div>
      <p className="uw-automation-card-prompt">{task.prompt}</p>
      <p className="uw-automation-card-plan">{task.schedule_text}</p>
      <p className="uw-automation-card-state">{taskStateText(task)}</p>
    </div>
  );
}

function SkeletonCards() {
  return (
    <CardGrid minItemWidth={320}>
      {[0, 1, 2].map((index) => (
        <div key={index} className="uw-automation-card uw-automation-skeleton" aria-hidden="true">
          <div className="uw-automation-skeleton-line is-title" />
          <div className="uw-automation-skeleton-line" />
          <div className="uw-automation-skeleton-line is-short" />
        </div>
      ))}
    </CardGrid>
  );
}

export default function AutomationListPage() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const tasks = useAutomationTasks(false);
  const deleted = useAutomationTasks(true);
  const update = useUpdateAutomationTask();
  const remove = useRemoveAutomationTask();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AutomationTaskView | null>(null);
  const [removing, setRemoving] = useState(false);
  const [deletedOpen, setDeletedOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<SortKey>("updated");
  const appliedKey = useRef<string | null>(null);

  // 页头菜单「空白创建」与模板页签点选共用：按路由 state 打开创建弹窗
  useEffect(() => {
    if (location.key === appliedKey.current) return;
    const state = location.state as { openCreate?: boolean; automationTemplate?: AutomationTemplateView } | null;
    if (state === null) return;
    appliedKey.current = location.key;
    if (state.automationTemplate !== undefined) setDialog({ mode: "create", template: state.automationTemplate });
    else if (state.openCreate === true) setDialog({ mode: "create" });
  }, [location.key, location.state]);

  const onCreateMenu: MenuProps["onClick"] = ({ key }) => {
    if (key === "blank") setDialog({ mode: "create" });
    else if (key === "template") navigate("/automations/templates");
    else navigate("/chat", { state: { newDraft: true, draftText: AUTOMATION_GUIDE_TEXT } });
  };

  const onToggle = async (task: AutomationTaskView, next: boolean) => {
    const result = await update.mutateAsync({ task_id: task.id, enabled: next });
    if (result.status !== 200) message.error(describeError(result).message);
  };

  const confirmDelete = async () => {
    if (deleteTarget === null) return;
    setRemoving(true);
    try {
      const result = await remove.mutateAsync(deleteTarget.id);
      if (result.status === 204) setDeleteTarget(null);
      else message.error(describeError(result).message);
    } finally {
      setRemoving(false);
    }
  };

  const deletedIds = useMemo(
    () => new Set((deleted.data ?? []).map((task) => task.id)),
    [deleted.data],
  );

  const visible = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    const list = (tasks.data ?? []).filter((task) => {
      if (status !== "all" && statusOf(task) !== status) return false;
      if (needle === "") return true;
      return task.name.toLowerCase().includes(needle) || task.prompt.toLowerCase().includes(needle);
    });
    return [...list].sort((left, right) => {
      if (sort === "created") return right.created_at.localeCompare(left.created_at);
      if (sort === "next_due") {
        if (left.next_due_at === null && right.next_due_at === null) return 0;
        if (left.next_due_at === null) return 1;
        if (right.next_due_at === null) return -1;
        return left.next_due_at.localeCompare(right.next_due_at);
      }
      return right.updated_at.localeCompare(left.updated_at);
    });
  }, [tasks.data, status, keyword, sort]);

  const hasFilters = keyword.trim() !== "" || status !== "all";
  const deletedTasks = deleted.data ?? [];
  const refresh = () => {
    void tasks.refetch();
    void deleted.refetch();
  };

  return (
    <AutomationShell onRefresh={refresh}>
      {tasks.isPending ? (
        <SkeletonCards />
      ) : (
        <QueryState
          query={tasks}
          empty={(data) => data.length === 0}
          emptyTitle={AUTOMATION_COPY.empty}
          emptyAction={(
            <div className="uw-automation-empty-actions">
              <Button type="primary" onClick={() => setDialog({ mode: "create" })}>
                {AUTOMATION_COPY.createBlank}
              </Button>
              <Button onClick={() => navigate("/automations/templates")}>
                {AUTOMATION_COPY.createFromTemplate}
              </Button>
              <Button
                onClick={() => navigate("/chat", {
                  state: { newDraft: true, draftText: AUTOMATION_GUIDE_TEXT },
                })}
              >
                {AUTOMATION_COPY.createInChat}
              </Button>
            </div>
          )}
        >
          {(data) => (
            <>
              <div className="uw-automation-toolbar">
                <Input
                  className="uw-automation-search"
                  allowClear
                  prefix={<SearchOutlined />}
                  placeholder={AUTOMATION_COPY.searchPlaceholder}
                  aria-label={AUTOMATION_COPY.searchPlaceholder}
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                />
                <Segmented
                  value={status}
                  onChange={(value) => setStatus(value as StatusFilter)}
                  options={[
                    { value: "all", label: AUTOMATION_COPY.filterAll },
                    { value: "enabled", label: AUTOMATION_COPY.filterEnabled },
                    { value: "paused", label: AUTOMATION_COPY.filterPaused },
                    { value: "expired", label: AUTOMATION_COPY.filterExpired },
                  ]}
                />
                <Select
                  className="uw-automation-sort"
                  value={sort}
                  aria-label="排序"
                  virtual={false}
                  onChange={(value) => setSort(value)}
                  options={[
                    { value: "updated", label: AUTOMATION_COPY.sortUpdated },
                    { value: "created", label: AUTOMATION_COPY.sortCreated },
                    { value: "next_due", label: AUTOMATION_COPY.sortNextDue },
                  ]}
                  suffixIcon={<DownOutlined />}
                />
              </div>
              {visible.length === 0 && hasFilters ? (
                <div className="uw-automation-empty-filtered">
                  <p>{AUTOMATION_COPY.emptyFiltered}</p>
                  <Button
                    onClick={() => {
                      setKeyword("");
                      setStatus("all");
                    }}
                  >
                    {AUTOMATION_COPY.clearFilters}
                  </Button>
                </div>
              ) : (
                <CardGrid minItemWidth={320}>
                  {visible.map((task) => (
                    <TaskCard
                      key={task.id}
                      task={task}
                      onToggle={(target, next) => void onToggle(target, next)}
                      onEdit={(target) => setDialog({ mode: "edit", task: target })}
                      onHistory={(target) => navigate(`/automations/runs?task=${encodeURIComponent(target.id)}`)}
                      onDelete={setDeleteTarget}
                    />
                  ))}
                </CardGrid>
              )}
            </>
          )}
        </QueryState>
      )}
      {deletedTasks.length > 0 && (
        <section className="uw-automation-deleted" aria-label={AUTOMATION_COPY.deletedSection}>
          <button
            type="button"
            className="uw-automation-deleted-head"
            aria-expanded={deletedOpen}
            onClick={() => setDeletedOpen((current) => !current)}
          >
            {AUTOMATION_COPY.deletedSection}（{deletedTasks.length}）
          </button>
          {deletedOpen && (
            <>
              <p className="uw-automation-field-note">{AUTOMATION_COPY.deletedHint}</p>
              <ul className="uw-automation-deleted-list">
                {deletedTasks.map((task) => (
                  <li key={task.id} className="uw-automation-deleted-row">
                    <span className="uw-automation-deleted-name">{task.name}</span>
                    <Button
                      size="small"
                      onClick={() => navigate(`/automations/runs?task=${encodeURIComponent(task.id)}`)}
                    >
                      {AUTOMATION_COPY.history}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      {dialog !== null && (
        <AutomationTaskDialog
          open
          mode={dialog.mode}
          task={dialog.mode === "edit" ? dialog.task : undefined}
          template={dialog.mode === "create" ? dialog.template : undefined}
          onClose={() => setDialog(null)}
          onSaved={() => setDialog(null)}
        />
      )}
      <Modal
        open={deleteTarget !== null}
        title={AUTOMATION_COPY.deleteTitle}
        onOk={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
        okText={AUTOMATION_COPY.deleteConfirm}
        cancelText={AUTOMATION_COPY.cancel}
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ autoFocus: true }}
        confirmLoading={removing}
      >
        <Typography.Text type="secondary">{AUTOMATION_COPY.deleteDescription}</Typography.Text>
      </Modal>
    </AutomationShell>
  );
}
