import { codeOf, type AuthCallResult } from "../api";

const MESSAGES: Record<string, string> = {
  SPACE_FOLDER_CONFIRM_REQUIRED: "该文件夹位于网络盘或可移动盘，请确认后继续。",
  SPACE_NAME_TAKEN: "工作空间名称已存在，请换一个名称。",
  SPACE_LIMIT_REACHED: "工作空间或文件夹数量已达上限。",
  SPACE_DELETE_FORBIDDEN: "默认工作空间不可删除，只能归档。",
  SPACE_FOLDER_DUPLICATE: "该文件夹已绑定到此工作空间。",
  SPACE_FOLDER_IN_USE: "文件夹仍被会话使用，请先处理占用会话。",
  SPACE_SESSION_BUSY: "会话正在运行，暂时无法迁移。",
  SPACE_MIGRATE_FORBIDDEN: "当前账号或权限不允许迁移到此工作空间。",
  ACCOUNT_EMAIL_TAKEN: "该邮箱已注册，请直接登录。",
  REGISTRATION_CLOSED: "当前暂未开放自助注册。",
  REGISTRATION_DOMAIN_BLOCKED: "该邮箱域名不在允许范围内。",
  AUTH_METHOD_DISABLED: "该登录方式当前不可用。",
  INVITATION_EMAIL_MISMATCH: "邀请邮箱与当前登录账号不一致，请使用被邀邮箱登录。",
  INVITATION_NOT_FOUND: "邀请链接无效或已失效。",
  INVITATION_EXPIRED: "邀请链接已过期，请联系组织管理员。",
  ORG_NOT_FOUND: "未找到对应组织。",
  ORG_SEAT_FULL: "组织席位已满，请联系管理员扩容。",
  ORG_OWNER_TRANSFER_REQUIRED: "所有者需先移交组织，不能直接退出。",
  BILLING_INSUFFICIENT_CREDIT: "积分不足，请先补充积分。",
  BILLING_QUOTA_EXCEEDED: "本月组织额度已用完，请联系管理员。",
  MODEL_NOT_READY: "该模型当前不可用，请选择其他模型。",
  MODEL_SWITCH_CONFLICT: "当前轮次不能切换模型，请结束后重试。",
  CHAT_SEND_FAILED: "消息发送失败，请重试。",
  CHAT_RESULT_UNKNOWN: "发送结果未知，请刷新会话列表确认，不要重复发送。",
  CHAT_BIND_FAILED: "会话已创建，但工作空间绑定失败，请重试。",
};

export interface DescribedError {
  message: string;
  technicalDetail?: string;
}

export function describeError(result: AuthCallResult): DescribedError {
  const code = codeOf(result);
  const detail = result.body.detail;
  const technicalDetail = typeof detail === "string" ? detail
    : typeof detail === "object" && detail !== null && typeof detail.message === "string" ? detail.message
      : undefined;
  return {
    message: code === undefined ? "操作未完成，请稍后重试" : MESSAGES[code] ?? "操作未完成，请稍后重试",
    ...(technicalDetail === undefined ? {} : { technicalDetail }),
  };
}

export const errorMessage = (result: AuthCallResult): string => describeError(result).message;

export function chatSendMessage(result: { code?: string; detail?: string }): string {
  if (result.code === "CHAT_RESULT_UNKNOWN") return MESSAGES.CHAT_RESULT_UNKNOWN;
  if (result.code === "CHAT_BIND_FAILED") return MESSAGES.CHAT_BIND_FAILED;
  if (result.code === "CHAT_SEND_FAILED") return MESSAGES.CHAT_SEND_FAILED;
  return "消息发送失败，请重试。";
}

/** 查询类错误的产品文案（T14：原始信息只进技术详情，不直出主标签）。 */
export function queryErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/嵌入|工厂|embedding/i.test(raw)) {
    return "嵌入服务暂不可用，文档导入与检索已停用；恢复前请勿重试导入。";
  }
  if (/网络|network|fetch|ECONN|超时|timeout/i.test(raw)) {
    return "网络或服务暂不可用，请稍后重试。";
  }
  return "读取失败，请稍后重试。";
}
