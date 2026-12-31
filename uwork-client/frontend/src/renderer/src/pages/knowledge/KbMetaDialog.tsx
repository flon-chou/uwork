import { SearchOutlined } from "@ant-design/icons";
import { App, Button, Checkbox, Form, Input, Modal, Popover } from "antd";
import { useEffect, useMemo, useState } from "react";
import { WorkspaceIcon } from "../../components/WorkspaceIcon";
import { IconChevronDown, IconChevronUp } from "../../components/ui/ChevronIcon";
import {
  KB_COPY,
  KB_NAME_MAX_LENGTH,
  kbCreateErrorMessage,
  kbErrorMessage,
} from "../../copy/knowledge";
import {
  useBindKbToSpace,
  useCreateKb,
  useKbCreateReadiness,
  useUpdateKb,
} from "../../queries/kb";
import { useWorkspaces } from "../../queries/workspace";

export interface KbMetaDialogProps {
  open: boolean;
  mode: "create" | "edit";
  kbId?: string;
  initialName?: string;
  onCancel: () => void;
  onSaved: () => void;
}

interface KbMetaForm {
  name: string;
}

/** 新建与编辑复用同一弹窗：只有名称输入（简介自动维护，US-CLI-208）；新建可选关联工作空间。 */
export function KbMetaDialog({
  open,
  mode,
  kbId,
  initialName,
  onCancel,
  onSaved,
}: KbMetaDialogProps) {
  const { message } = App.useApp();
  const [form] = Form.useForm<KbMetaForm>();
  const [submitting, setSubmitting] = useState(false);
  const [spaceOpen, setSpaceOpen] = useState(false);
  const [spaceSearch, setSpaceSearch] = useState("");
  const [selectedSpaceIds, setSelectedSpaceIds] = useState<string[]>([]);
  const createKb = useCreateKb();
  const updateKb = useUpdateKb();
  const bindKb = useBindKbToSpace();
  const readiness = useKbCreateReadiness(open && mode === "create");
  const workspaces = useWorkspaces({ enabled: open && mode === "create" });
  const watchedName = Form.useWatch("name", form);
  const nameLength = typeof watchedName === "string" ? watchedName.length : 0;

  useEffect(() => {
    if (!open) {
      setSpaceOpen(false);
      setSpaceSearch("");
      return;
    }
    setSubmitting(false);
    setSpaceOpen(false);
    setSpaceSearch("");
    setSelectedSpaceIds([]);
    if (mode === "create") {
      form.resetFields();
    } else {
      form.setFieldsValue({ name: initialName ?? "" });
    }
  }, [open, mode, kbId, initialName, form]);

  const candidates = useMemo(
    () => (workspaces.data ?? []).filter(
      (space) => space.kind === "normal" && space.status === "active" && space.owner_type !== "organization",
    ),
    [workspaces.data],
  );
  const visibleSpaces = useMemo(() => {
    const needle = spaceSearch.trim().toLowerCase();
    if (needle.length === 0) return candidates;
    return candidates.filter((space) => space.name.toLowerCase().includes(needle));
  }, [candidates, spaceSearch]);
  const selectedSpaces = useMemo(
    () => candidates.filter((space) => selectedSpaceIds.includes(space.id)),
    [candidates, selectedSpaceIds],
  );
  const selectedLabel = selectedSpaces.length === 0
    ? KB_COPY.selectSpace
    : selectedSpaces.map((space) => space.name).join("、");

  const toggleSpace = (spaceId: string, checked: boolean) => {
    setSelectedSpaceIds((previous) => (
      checked
        ? (previous.includes(spaceId) ? previous : [...previous, spaceId])
        : previous.filter((item) => item !== spaceId)
    ));
  };

  // 只有明确「未就绪」才禁用并提示管理员配置；读取失败不阻断创建（提交时按内核错误码提示）。
  const showUnavailable = mode === "create" && readiness.data?.ready === false;
  const showReadFail = mode === "create" && readiness.isError;
  const showCostHint = mode === "create" && !showUnavailable;
  const createBlocked =
    mode === "create" && !readiness.isError && readiness.data?.ready !== true;

  const bindCreatedKb = async (createdId: string) => {
    if (selectedSpaceIds.length === 0) return false;
    if (createdId === "") return true;
    let failed = false;
    for (const spaceId of selectedSpaceIds) {
      try {
        const result = await bindKb.mutateAsync({ spaceId, kbId: createdId });
        if (result.status !== 200) failed = true;
      } catch {
        failed = true;
      }
    }
    return failed;
  };

  const submit = async () => {
    let values: KbMetaForm;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const name = values.name.trim();
    setSubmitting(true);
    try {
      if (mode === "create") {
        const result = await createKb.mutateAsync({ name });
        if (result.status !== 200) {
          message.error(kbCreateErrorMessage(result));
          return;
        }
        const createdId = typeof result.body.kb_id === "string" ? result.body.kb_id : "";
        const bindFailed = await bindCreatedKb(createdId);
        if (bindFailed) message.warning(KB_COPY.createBindPartialFail);
        else message.success(KB_COPY.createSuccess);
      } else {
        if (kbId === undefined) return;
        const result = await updateKb.mutateAsync({ kb_id: kbId, name });
        if (result.status !== 200) {
          message.error(kbErrorMessage(result));
          return;
        }
        message.success(KB_COPY.saveSuccess);
      }
      onSaved();
    } finally {
      setSubmitting(false);
    }
  };

  const title = mode === "create"
    ? KB_COPY.createDialogTitle
    : KB_COPY.renameDialogTitle;

  const spacePanel = (
    <div className="uw-kb-space-panel">
      <Input
        aria-label={KB_COPY.searchSpace}
        placeholder={KB_COPY.searchSpace}
        prefix={<SearchOutlined aria-hidden />}
        allowClear
        value={spaceSearch}
        onChange={(event) => setSpaceSearch(event.target.value)}
      />
      {workspaces.isPending ? (
        <div className="uw-kb-space-state" role="status">{KB_COPY.bindSpaceLoading}</div>
      ) : workspaces.isError ? (
        <div className="uw-kb-space-error" role="alert">
          <span>{KB_COPY.bindSpaceLoadFail}</span>
          <Button size="small" onClick={() => void workspaces.refetch()}>{KB_COPY.retry}</Button>
        </div>
      ) : candidates.length === 0 ? (
        <div className="uw-kb-space-state">{KB_COPY.bindSpaceEmpty}</div>
      ) : visibleSpaces.length === 0 ? (
        <div className="uw-kb-space-state">{KB_COPY.bindSpaceNoMatch}</div>
      ) : (
        <div className="uw-kb-space-list" role="group" aria-label={KB_COPY.bindSpaceListAria}>
          {visibleSpaces.map((space) => (
            <Checkbox
              key={space.id}
              className="uw-kb-space-item"
              checked={selectedSpaceIds.includes(space.id)}
              onChange={(event) => toggleSpace(space.id, event.target.checked)}
            >
              <span className="uw-kb-space-label">
                <WorkspaceIcon icon={space.icon} color={space.color} className="uw-kb-space-icon" />
                <span className="uw-kb-space-name" title={space.name}>{space.name}</span>
              </span>
            </Checkbox>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <Modal
      title={title}
      open={open}
      centered
      width={520}
      className="uw-kb-modal"
      onOk={() => void submit()}
      onCancel={onCancel}
      okText={mode === "create" ? KB_COPY.createOk : KB_COPY.saveOk}
      cancelText={KB_COPY.cancel}
      confirmLoading={submitting}
      okButtonProps={{ disabled: submitting || createBlocked, size: "large" }}
      cancelButtonProps={{ disabled: submitting, size: "large" }}
      destroyOnHidden={false}
    >
      <div className="uw-kb-form-card">
        <div className="uw-kb-field">
          <div className="uw-kb-field-head">
            <label className="uw-kb-field-label" htmlFor="uw-kb-name-input">
              {KB_COPY.nameLabel}
            </label>
            <span className="uw-kb-field-count" aria-hidden="true">
              {`${nameLength}/${KB_NAME_MAX_LENGTH}`}
            </span>
          </div>
          <Form
            form={form}
            layout="vertical"
            autoComplete="off"
            onFinish={() => void submit()}
          >
            <Form.Item
              name="name"
              className="uw-kb-form-item"
              rules={[
                { required: true, whitespace: true, message: KB_COPY.nameRequired },
                { max: KB_NAME_MAX_LENGTH, message: KB_COPY.nameTooLong },
              ]}
            >
              <Input
                id="uw-kb-name-input"
                size="large"
                placeholder={KB_COPY.namePlaceholder}
                maxLength={KB_NAME_MAX_LENGTH}
                autoFocus
                disabled={submitting}
              />
            </Form.Item>
          </Form>
        </div>
        {mode === "create" && (
          <div className="uw-kb-field">
            <span id="uw-kb-space-label" className="uw-kb-field-label">
              {KB_COPY.spaceLabel}
            </span>
            <Popover
              open={spaceOpen}
              onOpenChange={(next) => {
                setSpaceOpen(next);
                if (!next) setSpaceSearch("");
              }}
              trigger="click"
              placement="bottomLeft"
              destroyOnHidden
              content={spacePanel}
              rootClassName="uw-kb-space-popover"
            >
              <button
                type="button"
                className={`uw-kb-select-trigger${spaceOpen ? " is-open" : ""}`}
                aria-labelledby="uw-kb-space-label"
                aria-haspopup="dialog"
                aria-expanded={spaceOpen}
                aria-describedby="uw-kb-space-hint"
                disabled={submitting}
              >
                <span
                  className={`uw-kb-select-value${selectedSpaces.length === 0 ? " is-placeholder" : ""}`}
                  title={selectedSpaces.length === 0 ? undefined : selectedLabel}
                >
                  {selectedLabel}
                </span>
                {spaceOpen
                  ? <IconChevronUp aria-hidden />
                  : <IconChevronDown aria-hidden />}
              </button>
            </Popover>
            <p id="uw-kb-space-hint" className="uw-kb-field-hint">
              {KB_COPY.spaceHint}
            </p>
          </div>
        )}
        {(showCostHint || showUnavailable || showReadFail) && (
          <div className="uw-kb-form-hints">
            {showCostHint && (
              <p className="uw-kb-dialog-hint">{KB_COPY.addCostNotice}</p>
            )}
            {showUnavailable && (
              <p className="uw-kb-dialog-hint" role="status">{KB_COPY.createUnavailable}</p>
            )}
            {showReadFail && (
              <p className="uw-kb-dialog-hint" role="status">{KB_COPY.readFail}</p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
