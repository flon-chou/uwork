import { codeOf, type AuthCallResult } from "../api";

const MESSAGES: Record<string, string> = {
  SPACE_FOLDER_CONFIRM_REQUIRED: "该文件夹位于网络盘或可移动盘，请确认后继续。",
  SPACE_NAME_TAKEN: "工作空间名称已存在，请换一个名称。",
  SPACE_LIMIT_REACHED: "工作空间或文件夹数量已达上限。",
  SPACE_DELETE_FORBIDDEN: "默认工作空间不可删除，只能归档。",
  SPACE_FOLDER_DUPLICATE: "该文件夹已绑定到此工作空间。",
  SPACE_FOLDER_IN_USE: "文件夹仍被会话使用，请先处理占用会话。",
  SPACE_DEFAULT_DIRECTORY_UNCONFIRMED: "默认任务目录未确认，请在设置中重新选择后重试。",
  SPACE_DEFAULT_DIRECTORY_UNAVAILABLE: "默认任务目录不可用，请在设置中重新选择后重试。",
  SPACE_EXECUTION_ROOT_UNAVAILABLE: "工作目录不可用，请重新绑定文件夹后重试。",
  SPACE_SESSION_UNBOUND: "会话未关联工作空间，请重新绑定后重试。",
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
  PERSONAL_PREFERENCE_INVALID: "个人偏好内容不符合要求，请修改后再保存。",
  PERSONAL_PREFERENCE_CORRUPT: "个人偏好数据异常，请稍后重试。",
  PERSONAL_PREFERENCE_READ_FAILED: "个人偏好读取失败，请稍后重试。",
  PERSONAL_PREFERENCE_WRITE_FAILED: "个人偏好保存失败，请稍后重试。",
  MEMORY_MODEL_REQUIRED: "账号级记忆模型未配置或不可用。",
  VECTOR_MODEL_REQUIRED: "暂时无法完成该操作，请联系管理员完成平台配置后重试。",
  CUSTOM_MODEL_PURPOSE_INVALID: "模型用途或向量维度不符合要求。",
  AUTOMATION_TASK_LIMIT_REACHED: "定时任务数量已达上限，请先删除不用的任务。",
  AUTOMATION_TASK_INVALID: "任务内容不符合要求，请检查后重试。",
  AUTOMATION_SCHEDULE_INVALID: "运行时间设置无效，请重新选择后重试。",
  AUTOMATION_SPACE_REQUIRED: "请选择可用的工作空间。",
  AUTOMATION_TASK_NOT_FOUND: "该定时任务不存在或已删除。",
  AUTOMATION_RERUN_CONFLICT: "这条执行记录暂时不能补跑，请刷新后重试。",
  AUTOMATION_MODEL_INVALID: "所选模型当前不可用，请更换后重试。",
  task_disabled: "任务已停用，本次未执行。",
  task_deleted: "任务已删除，本次未执行。",
  interrupted: "任务执行被中断。",
  expired: "任务执行已过期。",
  execution_error: "任务执行失败，请稍后重试。",
  BILLING_SUBJECT_SUSPENDED: "当前账号状态无法开始执行，请稍后重试。",
  KB_NOT_FOUND: "知识库不存在或已删除",
  KB_CONFIRM_REQUIRED: "请确认后再继续操作",
  KB_EMBEDDING_LOCKED: "暂时无法继续操作，请稍后重试",
  KB_EMBEDDING_UNAVAILABLE: "暂时无法继续操作，请稍后重试",
  KB_DOC_NOT_FOUND: "文档不存在或已删除",
  KB_DOC_TEXT_UNAVAILABLE: "此格式暂不支持在线查看",
  KB_DOC_RETRY_UNSUPPORTED: "无法重试，请重新添加文档",
  CHAT_SEND_FAILED: "消息发送失败，请重试。",
  CHAT_DISPATCH_INVALID: "发送请求无效，请检查后重试。",
  CHAT_OFFICIAL_UNAVAILABLE: "服务暂不可用，请稍后重试。",
  CHAT_NOT_FOUND: "会话或发送记录不存在。",
  CHAT_RESULT_UNKNOWN: "发送结果未知，请刷新会话列表确认，不要重复发送。",
  CHAT_ADMISSION_UNKNOWN: "暂时无法确认准入，决定未提交。",
  CHAT_DISPATCH_CONFLICT: "发送请求与已有记录冲突，请重试。",
  CHAT_DISPATCH_ORPHANED: "本轮已丢失，请重试。",
  CHAT_DISPATCH_SETUP_FAILED: "本轮未能启动，请重试。",
  CHAT_BRANCH_TARGET_INVALID: "仅已完成的助手回复支持创建分支任务。",
  CHAT_BRANCH_CONFLICT: "当前任务暂不能创建分支任务，请稍后重试。",
  CHAT_BRANCH_FAILED: "创建分支任务失败，请重试。",
  HOOKS_REQUEST_DENIED: "本次请求被拒绝，请调整后重试。",
  USER_HOOKS_CONFIG_INVALID: "用户级 hooks 配置不符合要求，请检查后再保存。",
  DEVICE_REGISTRATION_FAILED: "设备身份初始化或登记失败，请重试。",
  LOCAL_DEVICE_IDENTITY_MISMATCH: "本机设备身份与已有记录不一致，请恢复设备密钥后重试。",
  LOCAL_DEVICE_ACCOUNT_CONFLICT: "该账号已绑定其他云端设备，请先注销旧设备。",
  DEVICE_REVOKED: "本机设备已被吊销，请联系管理员或重新注册设备。",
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

// —— Task 18：任务/工作空间永久删除的置灰与失败文案（§14.6）——
// 本地投影 delete_block_reason 与端点 409 extra.reason 同名（in_flight/editing/settling）；
// 前端投影只做置灰提示，删除资格最终裁决在删除端点。

/** 删除入口置灰短标签（菜单项「删除（×××）」用）。 */
const DELETE_BLOCK_LABELS: Record<string, string> = {
  in_flight: "会话进行中",
  editing: "正在编辑",
  settling: "正在结算",
};

/** 删除被拒的完整提示（按 reason/错误码映射为可理解文案）。 */
const DELETE_BLOCK_MESSAGES: Record<string, string> = {
  in_flight: "会话仍在进行中，结束后才能删除。",
  editing: "正在编辑重发，完成或取消后才能删除。",
  settling: "正在结算，结算完成后才能删除。",
  managed: "该任务由专家团等外部托管，不能在此删除。",
};

/** 删除入口置灰短标签；未知原因落兜底文案「暂不能删除」，不回显未知枚举。 */
export function deleteBlockLabel(reason: string): string {
  return DELETE_BLOCK_LABELS[reason] ?? "暂不能删除";
}

function deleteBlockReasonOf(result: AuthCallResult): string | null {
  const detail = result.body.detail;
  if (typeof detail === "object" && detail !== null) {
    const reason = (detail as Record<string, unknown>).reason;
    if (typeof reason === "string" && reason !== "") return reason;
  }
  return null;
}

/** 永久删除失败的产品文案（409 阻塞按 reason 映射；503 可重试；其余按错误码兜底）。 */
export function deleteBlockedMessage(result: AuthCallResult): string {
  if (result.status === 503) return "删除未完成，请稍后重试。";
  const reason = deleteBlockReasonOf(result);
  if (reason !== null && DELETE_BLOCK_MESSAGES[reason] !== undefined) {
    return DELETE_BLOCK_MESSAGES[reason];
  }
  const code = codeOf(result);
  if (code === "MANAGED_SESSION_DELETE_FORBIDDEN") return DELETE_BLOCK_MESSAGES.managed;
  if (code === "SPACE_DELETE_FORBIDDEN") return "默认工作空间不可删除，只能归档。";
  return "删除未完成，请稍后重试。";
}

/** 「模型不可用」统一主文案（覆盖模型本身不可用、平台欠费/额度用尽、供应商限流/额度不足、模型凭证失效四类）。 */
export const MODEL_UNAVAILABLE_MESSAGE = "模型不可用，请尝试切换模型";

export type ModelUnavailableKind = "model" | "billing" | "provider" | "credential";

/** 错误码归类：四类模型不可用；key 含网关/预检/自定义模型/平台计费码与停止原因同义值。 */
const MODEL_UNAVAILABLE_CODES: Record<string, ModelUnavailableKind> = {
  MODEL_NOT_READY: "model",
  GATEWAY_MODEL_NOT_FOUND: "model",
  GATEWAY_CHANNEL_UNAVAILABLE: "model",
  CUSTOM_MODEL_NOT_FOUND: "model",
  BILLING_INSUFFICIENT_CREDIT: "billing",
  BILLING_QUOTA_EXCEEDED: "billing",
  credit_exhausted: "billing",
  quota_exhausted: "billing",
  CUSTOM_MODEL_SECRET_MISSING: "credential",
  GATEWAY_TOKEN_INVALID: "credential",
};

export interface ModelUnavailableInput {
  code?: string | null;
  providerError?: { error_type?: string; provider_code?: string } | null;
}

/**
 * 单一归类点：判定错误是否属于「模型不可用」四类（气泡结论行、提示条、发送失败文案共用）。
 * 供应商错误按稳定类型归类（authentication/permission＝凭证失效、rate_limit＝限流或额度不足），
 * 业务码/停止原因按已登记码表归类。
 */
export function modelUnavailableKindOf(input: ModelUnavailableInput): ModelUnavailableKind | null {
  const providerError = input.providerError ?? null;
  if (providerError !== null) {
    if (providerError.error_type === "rate_limit") return "provider";
    if (providerError.error_type === "authentication" || providerError.error_type === "permission") {
      return "credential";
    }
  }
  for (const code of [providerError?.provider_code, input.code]) {
    if (typeof code !== "string" || code === "") continue;
    const kind = MODEL_UNAVAILABLE_CODES[code];
    if (kind !== undefined) return kind;
  }
  return null;
}

/** 错误码的具体短句（不含「模型不可用」统一主文案；提示条说明行按需取用）。 */
export function errorCodeMessage(code: string): string | undefined {
  return MESSAGES[code];
}

export function chatSendMessage(result: { code?: string; detail?: string }): string {
  if (modelUnavailableKindOf({ code: result.code }) !== null) return MODEL_UNAVAILABLE_MESSAGE;
  if (result.code === "HOOKS_REQUEST_DENIED") {
    const reason = (result.detail ?? "").trim();
    return reason !== "" ? `本次请求被拒绝：${reason}` : "本次请求被拒绝，请调整后重试。";
  }
  if (result.code !== undefined && MESSAGES[result.code] !== undefined) {
    return MESSAGES[result.code];
  }
  if (result.detail !== undefined && result.detail !== "") {
    return "消息发送失败，请重试。";
  }
  return "消息发送失败，请重试。";
}

/** 查询类错误的产品文案（T14：原始信息只进技术详情，不直出主标签）。 */
export function queryErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/网络|network|fetch|ECONN|超时|timeout/i.test(raw)) {
    return "网络或服务暂不可用，请稍后重试。";
  }
  return "读取失败，请稍后重试。";
}
