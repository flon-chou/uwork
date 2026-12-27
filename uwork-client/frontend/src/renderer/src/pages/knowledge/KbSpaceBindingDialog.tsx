import { App, Button, Checkbox, Input, Modal, Typography } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceIcon } from "../../components/WorkspaceIcon";
import { KB_COPY, kbErrorMessage } from "../../copy/knowledge";
import { useKbSpaces, useBindKbToSpace, useUnbindKbFromSpace } from "../../queries/kb";
import { useWorkspaces } from "../../queries/workspace";

export interface KbSpaceBindingDialogProps {
  open: boolean;
  kbId: string;
  kbName: string;
  onClose: () => void;
}

/** 知识库侧绑定工作空间（US-CLI-206）：Modal 多选自定义活跃工作空间，确定按勾选差异绑定/解绑。 */
export function KbSpaceBindingDialog({
  open,
  kbId,
  kbName,
  onClose,
}: KbSpaceBindingDialogProps) {
  const { message } = App.useApp();
  const workspaces = useWorkspaces({ enabled: open });
  const boundQuery = useKbSpaces(open ? kbId : null);
  const bindKb = useBindKbToSpace();
  const unbindKb = useUnbindKbFromSpace();
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const dirtyRef = useRef(false);

  const candidates = useMemo(
    () => (workspaces.data ?? []).filter(
      (space) => space.kind === "normal" && space.status === "active" && space.owner_type !== "organization",
    ),
    [workspaces.data],
  );
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (needle.length === 0) return candidates;
    return candidates.filter((space) => space.name.toLowerCase().includes(needle));
  }, [candidates, search]);

  useEffect(() => {
    if (!open) {
      dirtyRef.current = false;
      setSearch("");
      setActionError(null);
      setSubmitting(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || boundQuery.data === undefined || dirtyRef.current) return;
    // 用户未改动前跟随最新绑定；一旦勾选即不再被后台 refetch 覆盖
    setSelected(boundQuery.data.map((space) => space.space_id));
  }, [open, boundQuery.data, kbId]);

  const toggle = (spaceId: string, checked: boolean) => {
    dirtyRef.current = true;
    setSelected((previous) => (
      checked
        ? (previous.includes(spaceId) ? previous : [...previous, spaceId])
        : previous.filter((item) => item !== spaceId)
    ));
  };

  const save = async () => {
    if (kbId === "" || boundQuery.data === undefined) return;
    const currentIds = new Set(boundQuery.data.map((space) => space.space_id));
    const nextIds = new Set(selected);
    const toBind = candidates.filter((space) => nextIds.has(space.id) && !currentIds.has(space.id));
    const toUnbind = candidates.filter((space) => currentIds.has(space.id) && !nextIds.has(space.id));
    if (toBind.length === 0 && toUnbind.length === 0) {
      onClose();
      return;
    }
    setSubmitting(true);
    setActionError(null);
    try {
      for (const space of toBind) {
        const result = await bindKb.mutateAsync({ spaceId: space.id, kbId });
        if (result.status !== 200) {
          const detail = kbErrorMessage(result);
          setActionError(detail);
          message.error(detail);
          dirtyRef.current = false;
          await boundQuery.refetch();
          return;
        }
      }
      for (const space of toUnbind) {
        const result = await unbindKb.mutateAsync({ spaceId: space.id, kbId });
        if (result.status !== 200) {
          const detail = kbErrorMessage(result);
          setActionError(detail);
          message.error(detail);
          dirtyRef.current = false;
          await boundQuery.refetch();
          return;
        }
      }
      message.success(KB_COPY.saveSuccess);
      onClose();
    } catch {
      setActionError(KB_COPY.actionFail);
      message.error(KB_COPY.actionFail);
      dirtyRef.current = false;
      await boundQuery.refetch();
    } finally {
      setSubmitting(false);
    }
  };

  const loadFailed = workspaces.isError || boundQuery.isError;
  const loading = workspaces.isPending || boundQuery.isPending;
  const createBlock = loading || loadFailed;

  return (
    <Modal
      open={open}
      title={KB_COPY.bindSpaceDialogTitle(kbName)}
      width={520}
      centered
      onOk={() => void save()}
      onCancel={onClose}
      okText={KB_COPY.bindSpaceOk}
      cancelText={KB_COPY.cancel}
      confirmLoading={submitting}
      okButtonProps={{ disabled: createBlock }}
      cancelButtonProps={{ autoFocus: true }}
      destroyOnHidden
      className="uw-kb-bind-modal"
    >
      <div className="uw-kb-bind-panel">
        <Typography.Text type="secondary" className="uw-kb-bind-intro">
          {KB_COPY.bindSpaceIntro}
        </Typography.Text>
        {loading ? (
          <div className="uw-kb-bind-status" role="status">
            <Typography.Text type="secondary">{KB_COPY.bindSpaceLoading}</Typography.Text>
          </div>
        ) : loadFailed ? (
          <div className="uw-ws-query-error" role="alert">
            <span>{KB_COPY.bindSpaceLoadFail}</span>
            <Button
              size="small"
              onClick={() => {
                void workspaces.refetch();
                void boundQuery.refetch();
              }}
            >
              {KB_COPY.retry}
            </Button>
          </div>
        ) : candidates.length === 0 ? (
          <div className="uw-kb-bind-empty">
            <Typography.Text type="secondary">{KB_COPY.bindSpaceEmpty}</Typography.Text>
          </div>
        ) : (
          <>
            <Input
              allowClear
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={KB_COPY.searchSpace}
              aria-label={KB_COPY.searchSpace}
            />
            {visible.length === 0 ? (
              <div className="uw-kb-bind-empty">
                <Typography.Text type="secondary">{KB_COPY.bindSpaceNoMatch}</Typography.Text>
              </div>
            ) : (
              <div className="uw-kb-space-list" role="group" aria-label={KB_COPY.bindSpaceListAria}>
                {visible.map((space) => (
                  <Checkbox
                    key={space.id}
                    className="uw-kb-space-item"
                    checked={selected.includes(space.id)}
                    onChange={(event) => toggle(space.id, event.target.checked)}
                  >
                    <span className="uw-kb-space-label">
                      <WorkspaceIcon icon={space.icon} color={space.color} className="uw-kb-space-icon" />
                      <span className="uw-kb-space-name" title={space.name}>{space.name}</span>
                    </span>
                  </Checkbox>
                ))}
              </div>
            )}
          </>
        )}
        {actionError !== null && (
          <div className="uw-ws-query-error" role="alert">
            <span>{actionError}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
