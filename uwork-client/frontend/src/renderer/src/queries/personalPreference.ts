/**
 * 个人偏好查询（账号级本机；内核 GET/PUT /v1/personal-preference）。
 *
 * 查询键含账号维度（切号不串读）；读取失败抛带状态的可读错误，
 * 页面据此显示错误态并禁止以空表单覆盖。
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey } from "./keys";
import {
  codeOf,
  type AuthCallResult,
  type PersonalPreferenceSavePayload,
  type PersonalPreferenceView,
} from "../api";
import { describeError, errorCodeMessage } from "../copy/errors";

const CHANNEL_MISSING_MESSAGE = "个人偏好通道不可用";
const LOGIN_EXPIRED_MESSAGE = "登录状态已失效，请重新登录后重试。";

export class PersonalPreferenceError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "PersonalPreferenceError";
    this.status = status;
  }
}

function operationFailedMessage(
  code: "PERSONAL_PREFERENCE_READ_FAILED" | "PERSONAL_PREFERENCE_WRITE_FAILED",
): string {
  return errorCodeMessage(code) ?? "操作未完成，请稍后重试。";
}

function errorFromResult(result: AuthCallResult): PersonalPreferenceError {
  const code = codeOf(result);
  const mapped = code === undefined ? undefined : errorCodeMessage(code);
  if (mapped !== undefined) return new PersonalPreferenceError(result.status, mapped);
  if (result.status === 401) return new PersonalPreferenceError(401, LOGIN_EXPIRED_MESSAGE);
  return new PersonalPreferenceError(result.status, describeError(result).message);
}

function parseView(body: Record<string, unknown>): PersonalPreferenceView {
  const maxChars = body.max_chars;
  if (
    typeof body.enabled !== "boolean"
    || typeof body.content !== "string"
    || typeof maxChars !== "number"
    || !Number.isFinite(maxChars)
    || maxChars <= 0
  ) {
    throw new PersonalPreferenceError(
      500,
      errorCodeMessage("PERSONAL_PREFERENCE_CORRUPT") ?? "个人偏好数据异常，请稍后重试。",
    );
  }
  return {
    enabled: body.enabled,
    content: body.content,
    max_chars: maxChars,
    updated_at: typeof body.updated_at === "string" ? body.updated_at : null,
  };
}

function personalPreferenceBridge(): Window["uwork"]["personalPreference"] {
  const bridge = window.uwork.personalPreference as Window["uwork"]["personalPreference"] | undefined;
  if (bridge === undefined) {
    throw new PersonalPreferenceError(0, CHANNEL_MISSING_MESSAGE);
  }
  return bridge;
}

export function usePersonalPreference() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "personal-preference"),
    queryFn: async (): Promise<PersonalPreferenceView> => {
      const bridge = personalPreferenceBridge();
      let result: AuthCallResult;
      try {
        result = await bridge.get();
      } catch {
        throw new PersonalPreferenceError(0, operationFailedMessage("PERSONAL_PREFERENCE_READ_FAILED"));
      }
      if (result.status !== 200) throw errorFromResult(result);
      return parseView(result.body);
    },
  });
}

export function useSavePersonalPreference() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: PersonalPreferenceSavePayload): Promise<PersonalPreferenceView> => {
      const bridge = personalPreferenceBridge();
      let result: AuthCallResult;
      try {
        result = await bridge.save(payload);
      } catch {
        throw new PersonalPreferenceError(0, operationFailedMessage("PERSONAL_PREFERENCE_WRITE_FAILED"));
      }
      if (result.status !== 200) throw errorFromResult(result);
      return parseView(result.body);
    },
    onSuccess: (view) => {
      queryClient.setQueryData(accountKey(accountId, "personal-preference"), view);
    },
  });
}
