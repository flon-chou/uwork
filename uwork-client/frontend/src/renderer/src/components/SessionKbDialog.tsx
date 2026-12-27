import { App, Button, Checkbox, Modal, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import { KB_COPY, kbErrorMessage } from "../copy/knowledge";
import {
  useKnowledgeBases,
  useSessionKbs,
  useSetSessionKbs,
} from "../queries/kb";

export interface SessionKbDialogProps {
  open: boolean;
  sessionId: string | null;
  sessionName: string;
  onClose: () => void;
}

/** 会话级挂接知识库（多选；跨重启保持）：只展示库名与文档数。 */
export function SessionKbDialog({
  open,
  sessionId,
  sessionName,
  onClose,
}: SessionKbDialogProps) {
  const { message } = App.useApp();
  const kbs = useKnowledgeBases();
  const current = useSessionKbs(open ? sessionId : null);
  const [selected, setSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const seededForRef = useRef<string | null>(null);
  const setKbs = useSetSessionKbs(sessionId ?? "");

  useEffect(() => {
    if (!open) {
      seededForRef.current = null;
      setSubmitting(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || current.data === undefined) return;
    const key = sessionId ?? "";
    // 仅打开边沿（或切换会话）播种一次：后台 refetch 不覆盖未保存勾选
    if (seededForRef.current === key) return;
    setSelected(current.data);
    seededForRef.current = key;
  }, [open, current.data, sessionId]);

  const toggle = (kbId: string, checked: boolean) => {
    setSelected((previous) => (
      checked
        ? (previous.includes(kbId) ? previous : [...previous, kbId])
        : previous.filter((item) => item !== kbId)
    ));
  };

  const save = async () => {
    if (sessionId === null) return;
    setSubmitting(true);
    try {
      const result = await setKbs.mutateAsync(selected);
      if (result.status !== 200) {
        message.error(kbErrorMessage(result));
        return;
      }
      message.success(KB_COPY.saveSuccess);
      onClose();
    } catch {
      message.error(KB_COPY.actionFail);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`挂接知识库${sessionName !== "" ? ` · ${sessionName}` : ""}`}
      onOk={() => void save()}
      onCancel={onClose}
      okText={KB_COPY.saveOk}
      cancelText={KB_COPY.cancel}
      confirmLoading={submitting}
      cancelButtonProps={{ autoFocus: true }}
      destroyOnHidden={false}
    >
      {kbs.isPending || current.isPending ? (
        <Typography.Text type="secondary">知识库加载中…</Typography.Text>
      ) : kbs.isError || current.isError ? (
        <div className="uw-kb-attach-error" role="alert">
          <Typography.Text type="secondary">{KB_COPY.readFail}</Typography.Text>
          <Button size="small" onClick={() => {
            void kbs.refetch();
            void current.refetch();
          }}>
            {KB_COPY.retry}
          </Button>
        </div>
      ) : (kbs.data?.kbs.length ?? 0) === 0 ? (
        <Typography.Text type="secondary">
          还没有知识库，可先到知识库页创建。
        </Typography.Text>
      ) : (
        <div className="uw-kb-attach-list" role="group" aria-label="选择要挂接的知识库">
          {kbs.data?.kbs.map((kb) => (
            <Checkbox
              key={kb.kb_id}
              checked={selected.includes(kb.kb_id)}
              onChange={(event) => toggle(kb.kb_id, event.target.checked)}
            >
              <span className="uw-kb-attach-name">{kb.name}</span>
              <span className="uw-kb-attach-count">{KB_COPY.docCount(kb.doc_count)}</span>
            </Checkbox>
          ))}
        </div>
      )}
    </Modal>
  );
}
