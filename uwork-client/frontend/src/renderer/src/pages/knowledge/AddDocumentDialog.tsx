import { App, Modal, Typography } from "antd";
import { useEffect, useState } from "react";
import type { KbDisclosure, KbSupportedTypes } from "../../api";
import {
  KB_COPY,
  KB_FILE_TOO_LARGE,
  KB_MAX_BATCH_FILES,
  KB_MAX_FILE_BYTES,
  KB_TOO_MANY_FILES,
  KB_UNSUPPORTED_FILES,
  kbErrorMessage,
} from "../../copy/knowledge";
import { useImportDocs } from "../../queries/kb";

export interface AddDocumentDialogProps {
  kbId: string;
  files: File[];
  supported: KbSupportedTypes | undefined;
  onClose: () => void;
}

interface StagedFile {
  filename: string;
  content: string;
}

function isSupportedFile(file: File, supported: KbSupportedTypes | undefined): boolean {
  if (supported === undefined) return true;
  const ext = file.name.toLowerCase().includes(".")
    ? `.${file.name.toLowerCase().split(".").pop()}`
    : "";
  const mime = (file.type || "").split(";")[0].trim().toLowerCase();
  const extensions = supported.extensions.map((item) => item.toLowerCase());
  const mediaTypes = supported.media_types.map((item) => item.toLowerCase());
  return (ext.length > 0 && extensions.includes(ext)) || (mime.length > 0 && mediaTypes.includes(mime));
}

function readFileAsB64(file: File): Promise<StagedFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result ?? "");
      const comma = data.indexOf(",");
      resolve({ filename: file.name, content: comma >= 0 ? data.slice(comma + 1) : data });
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取失败"));
    reader.readAsDataURL(file);
  });
}

/** 添加文档：校验上限与支持类型 → 读取文件 → 告知确认门（本地档不弹窗）→ 提交导入。 */
export function AddDocumentDialog({ kbId, files, supported, onClose }: AddDocumentDialogProps) {
  const { message } = App.useApp();
  const importDocs = useImportDocs(kbId);
  const [prepared, setPrepared] = useState<{ files: StagedFile[]; disclosure: KbDisclosure } | null>(null);
  const [processing, setProcessing] = useState(false);

  const submit = async (staged: StagedFile[], confirmed: boolean) => {
    setProcessing(true);
    try {
      const result = await importDocs.mutateAsync({ files: staged, confirmed });
      if (result.status !== 200) {
        const messageText = kbErrorMessage(result);
        message.error(messageText === "操作未完成，请稍后重试" ? KB_COPY.addUnavailable : messageText);
        setPrepared(null);
        onClose();
        return;
      }
      const runs = Array.isArray(result.body.runs) ? result.body.runs : staged;
      message.success(KB_COPY.addSuccess(runs.length));
      setPrepared(null);
      onClose();
    } finally {
      setProcessing(false);
    }
  };

  useEffect(() => {
    if (files.length === 0) return;
    let cancelled = false;
    setProcessing(true);
    const run = async () => {
      try {
        if (files.length > KB_MAX_BATCH_FILES) {
          message.error(KB_TOO_MANY_FILES);
          if (!cancelled) onClose();
          return;
        }
        if (files.some((file) => file.size > KB_MAX_FILE_BYTES)) {
          message.error(KB_FILE_TOO_LARGE);
          if (!cancelled) onClose();
          return;
        }
        if (files.some((file) => !isSupportedFile(file, supported))) {
          message.error(KB_UNSUPPORTED_FILES);
          if (!cancelled) onClose();
          return;
        }
        const staged = await Promise.all(files.map(readFileAsB64));
        const bridge = window.uwork.kb;
        if (bridge === undefined || cancelled) {
          if (!cancelled) message.error(KB_COPY.addUnavailable);
          return;
        }
        const disclosureResult = await bridge.disclosure(
          kbId,
          staged.map((file) => ({ filename: file.filename })),
        );
        if (cancelled) return;
        if (disclosureResult.status !== 200) {
          message.error(KB_COPY.addUnavailable);
          onClose();
          return;
        }
        const disclosure = disclosureResult.body as unknown as KbDisclosure;
        if (disclosure.requires_confirmation === false) {
          await submit(staged, true);
          return;
        }
        setPrepared({ files: staged, disclosure });
      } catch {
        if (!cancelled) {
          message.error(KB_COPY.addUnavailable);
          onClose();
        }
      } finally {
        if (!cancelled) setProcessing(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
    // 文件集合变化时重新走一轮告知确认
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, kbId, supported]);

  if (prepared === null) return null;
  const { disclosure } = prepared;
  return (
    <Modal
      title={KB_COPY.disclosureTitle}
      open
      onOk={() => void submit(prepared.files, true)}
      onCancel={() => {
        setPrepared(null);
        onClose();
      }}
      okText={KB_COPY.disclosureConfirm}
      cancelText={KB_COPY.cancel}
      confirmLoading={processing}
      cancelButtonProps={{ autoFocus: true }}
    >
      <div className="uw-kb-disclosure">
        <div className="uw-kb-disclosure-row">
          <Typography.Text strong>将发送到平台</Typography.Text>
          <Typography.Text>{disclosure.outbound || KB_COPY.disclosureOutbound}</Typography.Text>
        </div>
        <div className="uw-kb-disclosure-row">
          <Typography.Text strong>接收方</Typography.Text>
          <Typography.Text>{disclosure.target_service || KB_COPY.disclosureTarget}</Typography.Text>
        </div>
        <div className="uw-kb-disclosure-row">
          <Typography.Text strong>费用</Typography.Text>
          <Typography.Text>{disclosure.cost || KB_COPY.disclosureCost}</Typography.Text>
        </div>
        <Typography.Text type="secondary" className="uw-kb-disclosure-foot">
          {KB_COPY.disclosureFootnote}
        </Typography.Text>
      </div>
    </Modal>
  );
}
