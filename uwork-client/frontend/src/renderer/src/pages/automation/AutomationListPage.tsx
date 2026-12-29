import { EllipsisOutlined } from "@ant-design/icons";
import { App, Button, Dropdown, Modal, Switch, Typography, type MenuProps } from "antd";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { AutomationTaskView, AutomationTemplateView } from "../../api";
import { QueryState } from "../../components/QueryState";
import { CardGrid } from "../../components/ui/CardGrid";
import { IconClock } from "../../components/ui/ClockIcon";
import { AUTOMATION_COPY, AUTOMATION_GUIDE_TEXT, taskStateText } from "../../copy/automation";
import { describeError } from "../../copy/errors";
import {
  useAutomationTasks,
  useRemoveAutomationTask,
  useUpdateAutomationTask,
} from "../../queries/automation";
import { AutomationOccurrenceDrawer } from "./AutomationOccurrenceDrawer";
import { AutomationTaskDialog } from "./AutomationTaskDialog";
import "./automation.css";

type DialogState =
  | { mode: "create"; template?: AutomationTemplateView }
  | { mode: "edit"; task: AutomationTaskView };

type HistoryState = { task: AutomationTaskView; readOnly: boolean };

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
  const [history, setHistory] = useState<HistoryState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AutomationTaskView | null>(null);
  const [removing, setRemoving] = useState(false);
  const [deletedOpen, setDeletedOpen] = useState(false);
  const appliedTemplateKey = useRef<string | null>(null);

  // 从模板页点选返回：打开同一创建弹窗并预填名称、指令、计划
  const templateState = (location.state as { automationTemplate?: AutomationTemplateView } | null)
    ?.automationTemplate;
  useEffect(() => {
    if (templateState === undefined) return;
    if (appliedTemplateKey.current === location.key) return;
    appliedTemplateKey.current = location.key;
    setDialog({ mode: "create", template: templateState });
  }, [location.key, templateState]);

  const createItems: MenuProps["items"] = [
    { key: "blank", label: AUTOMATION_COPY.createBlank },
    { key: "template", label: AUTOMATION_COPY.createFromTemplate },
    { key: "chat", label: AUTOMATION_COPY.createInChat },
  ];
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

  const deletedTasks = deleted.data ?? [];

  return (
    <div className="uw-page">
      <div className="uw-page-inner">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">{AUTOMATION_COPY.title}</h1>
          </div>
          <Dropdown trigger={["click"]} menu={{ items: createItems, onClick: onCreateMenu }}>
            <Button type="primary" size="large">{AUTOMATION_COPY.newTask}</Button>
          </Dropdown>
        </div>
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
              <CardGrid minItemWidth={320}>
                {data.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    onToggle={(target, next) => void onToggle(target, next)}
                    onEdit={(target) => setDialog({ mode: "edit", task: target })}
                    onHistory={(target) => setHistory({ task: target, readOnly: false })}
                    onDelete={setDeleteTarget}
                  />
                ))}
              </CardGrid>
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
                        onClick={() => setHistory({ task, readOnly: true })}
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
      </div>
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
      {history !== null && (
        <AutomationOccurrenceDrawer
          key={history.task.id}
          open
          taskId={history.task.id}
          taskName={history.task.name}
          readOnly={history.readOnly}
          onClose={() => setHistory(null)}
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
    </div>
  );
}
