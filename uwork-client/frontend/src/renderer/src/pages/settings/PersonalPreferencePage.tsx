import { useEffect, useState } from "react";
import { Button, Input, Switch } from "antd";
import { DangerButton } from "../../components/ui/DangerButton";
import {
  SettingsCard,
  SettingsInlineError,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsSkeletonRows,
} from "../../components/settings/SettingsLayout";
import { useSavePersonalPreference, usePersonalPreference } from "../../queries/personalPreference";
import { useAuthStore } from "../../authStore";
import type { PersonalPreferenceSavePayload } from "../../api";

interface Draft {
  enabled: boolean;
  content: string;
}

const toLf = (text: string): string => text.replace(/\r\n?/g, "\n");
const countChars = (text: string): number => Array.from(toLf(text)).length;

function errorText(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "操作未完成，请稍后重试。";
}

/**
 * 个人偏好页（账号级本机）：开关与内容显式一起保存；读取失败不渲染空表单，防覆盖。
 */
export function PersonalPreferencePage() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const query = usePersonalPreference();
  const save = useSavePersonalPreference();
  const [draftState, setDraftState] = useState<Draft | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [failedPayload, setFailedPayload] = useState<PersonalPreferenceSavePayload | null>(null);

  useEffect(() => {
    setDraftState(null);
    setSavedNotice(false);
    setSaveError(null);
    setFailedPayload(null);
  }, [accountId]);

  if (query.isPending) {
    return (
      <SettingsSections data-testid="personal-preference-page">
        <SettingsSection title="偏好内容">
          <SettingsCard data-testid="personal-preference-card">
            <SettingsSkeletonRows rows={3} />
          </SettingsCard>
        </SettingsSection>
      </SettingsSections>
    );
  }
  if (query.isError || query.data === undefined) {
    return (
      <SettingsSections data-testid="personal-preference-page">
        <SettingsSection title="偏好内容">
          <SettingsCard data-testid="personal-preference-card">
            <SettingsRow
              title="偏好内容"
              control={(
                <SettingsInlineError onRetry={() => void query.refetch()}>
                  {errorText(query.error)}
                </SettingsInlineError>
              )}
            />
          </SettingsCard>
        </SettingsSection>
      </SettingsSections>
    );
  }

  const view = query.data;
  const baseline: Draft = { enabled: view.enabled, content: toLf(view.content) };
  const draft = draftState ?? baseline;
  const maxChars = view.max_chars;
  const count = countChars(draft.content);
  const overLimit = count > maxChars;
  const dirty = draft.enabled !== baseline.enabled || draft.content !== baseline.content;

  const updateDraft = (patch: Partial<Draft>): void => {
    setDraftState({ ...draft, ...patch });
    setSavedNotice(false);
    setSaveError(null);
    setFailedPayload(null);
  };

  const submit = async (payload: PersonalPreferenceSavePayload): Promise<void> => {
    setSaveError(null);
    setSavedNotice(false);
    setFailedPayload(null);
    try {
      await save.mutateAsync(payload);
      setDraftState(null);
      setSavedNotice(true);
    } catch (error) {
      setSaveError(errorText(error));
      setFailedPayload(payload);
    }
  };

  const handleSave = (): void => {
    if (!dirty || overLimit || save.isPending) return;
    void submit({ enabled: draft.enabled, content: draft.content });
  };

  const handleCancel = (): void => {
    setDraftState(null);
    setSaveError(null);
    setFailedPayload(null);
    setSavedNotice(false);
  };

  const handleClear = async (): Promise<void> => {
    await submit({ enabled: draft.enabled, content: "" });
  };

  const clearDisabled = save.isPending || (draft.content === "" && baseline.content === "");

  return (
    <SettingsSections data-testid="personal-preference-page">
      <SettingsSection title="偏好内容">
        <SettingsCard data-testid="personal-preference-card">
          <SettingsRow
            title="启用个人偏好"
            description="关闭后所有对话不再使用这段内容，已填写内容会保留。"
            control={(
              <Switch
                aria-label="启用个人偏好"
                checked={draft.enabled}
                disabled={save.isPending}
                onChange={(checked) => updateDraft({ enabled: checked })}
              />
            )}
          />
          <div className="uw-preference-form">
            <Input.TextArea
              aria-label="个人偏好内容"
              className="uw-preference-textarea"
              autoSize={{ minRows: 10, maxRows: 18 }}
              value={draft.content}
              disabled={save.isPending}
              aria-invalid={overLimit || undefined}
              aria-describedby="personal-preference-count"
              placeholder={"例如：\n- 回答先给结论，再列依据；中文为主，英文名称保留原文。\n- 我是文字工作者，常处理通知、汇报和总结，请使用简洁、正式的书面语。\n- 不确定的信息请直接说明，不要猜测；不要使用表情符号。"}
              onChange={(event) => updateDraft({ content: toLf(event.target.value) })}
            />
            <p className="uw-preference-guide">
              可以写回答风格、常用格式、你的工作背景、常用称呼和通用习惯。请勿填写密码、密钥、证件号等敏感信息。
            </p>
            <p
              id="personal-preference-count"
              className={`uw-preference-count${overLimit ? " uw-preference-count-over" : ""}`}
            >
              已用 {count} / {maxChars} 字
            </p>
            {overLimit && (
              <SettingsInlineError>
                内容超过 {maxChars} 字，请精简后再保存
              </SettingsInlineError>
            )}
            {saveError !== null && (
              <SettingsInlineError
                onRetry={failedPayload === null ? undefined : () => void submit(failedPayload)}
              >
                {saveError}
              </SettingsInlineError>
            )}
          </div>
          <div className="uw-preference-actions">
            <div className="uw-preference-status" role="status" aria-live="polite">
              <span>仅保存在本机，不会同步到其他设备</span>
              {savedNotice && (
                <span className="uw-settings-inline-success">已保存，后续对话生效</span>
              )}
              {!savedNotice && dirty && <span>有未保存修改</span>}
              {!savedNotice && !dirty && baseline.content.trim() === "" && <span>尚未设置</span>}
            </div>
            <div className="uw-preference-action-buttons">
              <Button
                type="primary"
                loading={save.isPending}
                disabled={!dirty || overLimit || save.isPending}
                onClick={handleSave}
              >
                保存
              </Button>
              <Button disabled={!dirty || save.isPending} onClick={handleCancel}>
                取消修改
              </Button>
              <DangerButton
                disabled={clearDisabled}
                confirmTitle="清空个人偏好？"
                confirmDescription="清空后，所有对话将不再使用这段内容，且无法恢复。"
                okText="确认清空"
                onConfirm={handleClear}
              >
                清空
              </DangerButton>
            </div>
          </div>
        </SettingsCard>
      </SettingsSection>
    </SettingsSections>
  );
}

export default PersonalPreferencePage;
