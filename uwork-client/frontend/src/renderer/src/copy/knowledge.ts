/** 知识库用户可见文案单一来源（US-CLI-205；client-ui §5；计划 §2.7 文案表）。 */

import { codeOf, type AuthCallResult } from "../api";

export type KbState = "idle" | "processing" | "attention";
export type KbDocState = "processing" | "ready" | "failed";
export type KbDocErrorCode =
  | "unreadable"
  | "scanned"
  | "timeout"
  | "quota"
  | "service"
  | "unknown";

export type DocErrorAction = "retry" | "download" | "delete" | "credits";

export const DOC_ACTION_LABELS: Record<DocErrorAction, string> = {
  retry: "重试",
  download: "下载原件",
  delete: "删除",
  credits: "查看额度",
};

export const DOC_STATE_LABELS: Record<KbDocState, string> = {
  processing: "处理中",
  ready: "可用",
  failed: "处理失败",
};

export function docStateLabel(state: string | null | undefined): string {
  if (state === "ready" || state === "failed" || state === "processing") {
    return DOC_STATE_LABELS[state];
  }
  return DOC_STATE_LABELS.processing;
}

export interface DocErrorPresentation {
  reason: string;
  actions: DocErrorAction[];
}

const DOC_ERRORS: Record<KbDocErrorCode, DocErrorPresentation> = {
  unreadable: {
    reason: "文件内容无法读取，可能已损坏或格式不受支持",
    actions: ["download", "delete"],
  },
  scanned: {
    reason: "这份文件是图片或扫描件，没有可读取的文字",
    actions: ["download", "delete"],
  },
  timeout: {
    reason: "处理超时，请重试",
    actions: ["retry"],
  },
  quota: {
    reason: "积分不足，处理已停止",
    actions: ["credits"],
  },
  service: {
    reason: "平台服务暂时不可用，请稍后重试",
    actions: ["retry"],
  },
  unknown: {
    reason: "处理失败，可重试；下载原件可保留文件",
    actions: ["retry", "download"],
  },
};

export function docErrorPresentation(code: string | null | undefined): DocErrorPresentation {
  if (code !== null && code !== undefined && code in DOC_ERRORS) {
    return DOC_ERRORS[code as KbDocErrorCode];
  }
  return DOC_ERRORS.unknown;
}

export function kbStateHint(state: string, failedCount?: number): string | null {
  if (state === "processing") return "有文档正在处理";
  if (state === "attention") {
    if (failedCount !== undefined && failedCount > 0) {
      return `${failedCount} 份文档处理失败`;
    }
    return "有文档处理失败";
  }
  return null;
}

export const KB_COPY = {
  title: "知识库",
  subtitle: "整理你的资料，方便随时查阅",
  newKb: "新建知识库",
  searchKb: "搜索知识库",
  searchDoc: "搜索文档",
  emptyKb: "还没有知识库",
  emptyKbHint: "点击右上角「新建知识库」开始整理资料",
  emptySearch: "没有找到匹配的知识库",
  emptyDocs: "还没有文档",
  emptyDocsHint: "点上方「添加文档」，或把文件拖进来",
  emptySearchDocs: "没有找到匹配的文档",
  noDescription: "暂无简介",
  docCount: (count: number) => `${count} 份文档`,
  addDoc: "添加文档",
  chooseDoc: "选择一个文档查看内容",
  processingDoc: "正在处理这份文档，完成后即可查看内容",
  failedDocTitle: "这份文档没能处理成功",
  failureReason: "处理失败原因",
  docSummary: "文档摘要",
  technicalDetail: "技术详情",
  nameLabel: "名称",
  namePlaceholder: "例如：工程手册",
  nameRequired: "请输入知识库名称",
  nameTooLong: "名称不能超过 50 字",
  spaceLabel: "关联工作空间（可选）",
  selectSpace: "选择工作空间",
  spaceHint: "关联后，工作空间中的 Agent 可优先找到此知识库。之后也可随时调整。",
  createOk: "创建知识库",
  saveOk: "保存",
  cancel: "取消",
  confirmDelete: "确认删除",
  rename: "重命名",
  delete: "删除",
  createSuccess: "知识库已创建",
  createBindPartialFail: "知识库已创建，但部分工作空间关联未成功，可在卡片菜单中重新绑定",
  saveSuccess: "已保存",
  deleteSuccess: "知识库已删除",
  docDeleteSuccess: "文档已删除",
  addSuccess: (count: number) => `已添加 ${count} 份文档，正在处理`,
  copiedSuccess: "已复制",
  copiedFail: "复制失败，请重试",
  readFail: "读取失败，请稍后重试",
  actionFail: "操作未完成，请稍后重试",
  createUnavailable: "暂时无法创建知识库，请联系管理员完成平台配置后重试",
  addUnavailable: "暂时无法添加文档，请稍后重试",
  createDialogTitle: "创建知识库",
  renameDialogTitle: "重命名知识库",
  deleteKbTitle: (name: string) => `删除知识库「${name}」？`,
  deleteKbDescription: "删除后知识库和其中的文档一并删除，无法恢复",
  deleteDocTitle: (filename: string) => `删除「${filename}」？`,
  deleteDocDescription: "删除后文档和内容一并删除，无法恢复",
  addCostNotice: "处理文档可能按用量计费，从积分中扣除",
  officeHint: "仅显示文字内容，下载可查看完整排版",
  unsupportedPreview: "此格式暂不支持在线查看",
  processingDownload: "下载原件",
  copy: "复制",
  download: "下载",
  retry: "重试",
  preview: "预览",
  rawView: "原文",
  readerView: "阅读器",
  openExternal: "用系统应用打开",
  openExternalFailed: "无法打开文件，请稍后重试",
  pdfTextHint: "以文字方式显示；原始排版可用系统应用打开",
  textView: "文本视图",
  addedAt: (value: string) => `添加于 ${value}`,
  boundSpaces: (count: number) => `已绑定到 ${count} 个工作空间`,
  bindKbTitle: (name: string) => `知识库 · ${name}`,
  close: "关闭",
  bindIntro: "在此工作空间的会话中，会自动检索以下已绑定的知识库。",
  boundKbsLabel: "已绑定的知识库",
  bindLoading: "知识库加载中…",
  bindLoadFail: "知识库加载失败",
  bindEmpty: "暂无绑定知识库；该工作空间的会话将不会检索任何知识库。",
  bindSelectPlaceholder: "选择知识库",
  bindSelectAria: "选择要添加的知识库",
  addKb: "添加知识库",
  noBindableKb: "没有可添加的知识库",
  bindSuccess: "知识库已绑定",
  unbind: "解绑",
  unbindSuccess: "已解绑（知识库与文档保留）",
  unbindConfirmTitle: "确认解绑知识库",
  unbindConfirmDescription: "解绑只移除工作空间与知识库的关联，知识库本体与文档保留。",
  unbindConfirmOk: "确认解绑",
  bindSpaceEntry: "绑定工作空间",
  bindSpaceDialogTitle: (kbName: string) => `绑定工作空间 · ${kbName}`,
  bindSpaceIntro: "选择要使用这个知识库的工作空间；这些工作空间的会话会自动检索它。",
  bindSpaceLoading: "工作空间加载中…",
  bindSpaceLoadFail: "工作空间加载失败",
  bindSpaceEmpty: "还没有可绑定的工作空间，请先新建工作空间。",
  bindSpaceNoMatch: "没有找到匹配的工作空间",
  searchSpace: "搜索工作空间",
  bindSpaceListAria: "选择要绑定的工作空间",
  bindSpaceOk: "确定",
} as const;

const KB_ERROR_MESSAGES: Record<string, string> = {
  VECTOR_MODEL_REQUIRED: KB_COPY.createUnavailable,
  KB_NOT_FOUND: "知识库不存在或已删除",
  KB_DOC_NOT_FOUND: "文档不存在或已删除",
  KB_DOC_TEXT_UNAVAILABLE: KB_COPY.unsupportedPreview,
  KB_DOC_RETRY_UNSUPPORTED: "无法重试，请重新添加文档",
  SPACE_KB_NOT_FOUND: "知识库不存在或已删除",
  SPACE_KB_DEFAULT_SPACE_FORBIDDEN: "默认工作空间不支持绑定知识库",
  SESSION_KB_NOT_FOUND: "知识库不存在或已删除",
  KB_CONFIRM_REQUIRED: "请确认后再继续操作",
  KB_EMBEDDING_LOCKED: "暂时无法继续操作，请稍后重试",
  KB_EMBEDDING_UNAVAILABLE: "暂时无法继续操作，请稍后重试",
};

/** 内核知识库错误码 → 用户语言提示（不暴露技术名词）。 */
export function kbErrorMessage(result: AuthCallResult): string {
  const code = codeOf(result);
  if (code !== undefined && KB_ERROR_MESSAGES[code] !== undefined) {
    return KB_ERROR_MESSAGES[code];
  }
  return "操作未完成，请稍后重试";
}

/** 建库失败提示：账号级向量模型未就绪统一指向管理员配置提示。 */
export function kbCreateErrorMessage(result: AuthCallResult): string {
  const code = codeOf(result);
  if (code === "VECTOR_MODEL_REQUIRED" || code === "KB_EMBEDDING_UNAVAILABLE" || code === "KB_EMBEDDING_LOCKED") {
    return KB_COPY.createUnavailable;
  }
  return kbErrorMessage(result);
}


export type DocKind = "markdown" | "text" | "pdf" | "image" | "word" | "excel" | "ppt" | "other";

export function docKindOf(doc: { filename: string; content_type: string | null }): DocKind {
  const mime = (doc.content_type ?? "").split(";")[0].trim().toLowerCase();
  const ext = doc.filename.toLowerCase().split(".").pop() ?? "";
  if (mime === "text/markdown" || ext === "md" || ext === "markdown") return "markdown";
  if (mime === "application/pdf" || ext === "pdf") return "pdf";
  if (mime.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext)) {
    return "image";
  }
  if (["doc", "docx"].includes(ext) || mime.includes("wordprocessingml") || mime === "application/msword") {
    return "word";
  }
  if (["xls", "xlsx", "csv"].includes(ext) || mime.includes("spreadsheetml") || mime === "application/vnd.ms-excel") {
    return "excel";
  }
  if (["ppt", "pptx"].includes(ext) || mime.includes("presentationml") || mime === "application/vnd.ms-powerpoint") {
    return "ppt";
  }
  if (mime.startsWith("text/")) return "text";
  return "other";
}

export function docTypeLabel(kind: DocKind): string {
  const labels: Record<DocKind, string> = {
    markdown: "Markdown",
    text: "文本",
    pdf: "PDF",
    image: "图片",
    word: "Word",
    excel: "Excel",
    ppt: "PPT",
    other: "文件",
  };
  return labels[kind];
}

export function isCopyableKind(kind: DocKind): boolean {
  return kind === "markdown" || kind === "text" || kind === "pdf" || kind === "word" || kind === "excel" || kind === "ppt";
}

export function isOfficeKind(kind: DocKind): boolean {
  return kind === "word" || kind === "excel" || kind === "ppt";
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const text = index === 0 || Number.isInteger(value) ? String(value) : value.toFixed(1);
  return `${text} ${units[index]}`;
}

/** 添加文档上限（实测校准后写入 client-ui §5）：单文件 20 MB、单次 20 份。 */
export const KB_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const KB_MAX_BATCH_FILES = 20;
export const KB_NAME_MAX_LENGTH = 50;
export const KB_FILE_TOO_LARGE = "文件过大，请拆分后再添加";
export const KB_TOO_MANY_FILES = `一次最多添加 ${KB_MAX_BATCH_FILES} 份文档，请分批添加`;
/** 不支持的文件格式提示：点出文件名；旧版 .doc／.ppt 给出另存为指引。 */
export function kbUnsupportedFilesMessage(names: string[]): string {
  const unique = Array.from(new Set(names));
  const shown = unique.slice(0, 3).join("、");
  const more = unique.length > 3 ? ` 等 ${unique.length} 份文件` : "";
  const hasLegacyOffice = unique.some((name) => /\.(doc|ppt)$/i.test(name));
  if (hasLegacyOffice) {
    return `暂不支持 ${shown}${more}；旧版 .doc / .ppt 请另存为 .docx / .pptx 后上传`;
  }
  return `暂不支持的文件格式：${shown}${more}`;
}
