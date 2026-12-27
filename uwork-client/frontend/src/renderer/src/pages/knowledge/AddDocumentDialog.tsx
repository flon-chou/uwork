import { App } from "antd";
import { useEffect } from "react";
import type { KbSupportedTypes } from "../../api";
import {
  KB_COPY,
  KB_FILE_TOO_LARGE,
  KB_MAX_BATCH_FILES,
  KB_MAX_FILE_BYTES,
  KB_TOO_MANY_FILES,
  kbErrorMessage,
  kbUnsupportedFilesMessage,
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

/** 添加文档：校验上限与支持类型 → 读取文件 → 直接导入（无外发告知确认门，ADR-046）。 */
export function AddDocumentDialog({ kbId, files, supported, onClose }: AddDocumentDialogProps) {
  const { message } = App.useApp();
  const importDocs = useImportDocs(kbId);

  useEffect(() => {
    if (files.length === 0) return;
    let cancelled = false;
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
        const unsupported = files.filter((file) => !isSupportedFile(file, supported));
        if (unsupported.length > 0) {
          message.error(kbUnsupportedFilesMessage(unsupported.map((file) => file.name)));
          if (!cancelled) onClose();
          return;
        }
        const staged = await Promise.all(files.map(readFileAsB64));
        if (cancelled) return;
        if (window.uwork.kb === undefined) {
          message.error(KB_COPY.addUnavailable);
          onClose();
          return;
        }
        const result = await importDocs.mutateAsync({ files: staged });
        if (cancelled) return;
        if (result.status !== 200) {
          const messageText = kbErrorMessage(result);
          message.error(messageText === "操作未完成，请稍后重试" ? KB_COPY.addUnavailable : messageText);
          onClose();
          return;
        }
        const runs = Array.isArray(result.body.runs) ? result.body.runs : staged;
        message.success(KB_COPY.addSuccess(runs.length));
        onClose();
      } catch {
        if (!cancelled) {
          message.error(KB_COPY.addUnavailable);
          onClose();
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, kbId, supported]);

  return null;
}
