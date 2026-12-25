import { useState } from "react";
import { Button, Modal } from "antd";
import { useNavigate } from "react-router";
import { useClearLocalData, useLocalData } from "../../queries/basicSettings";
import { DangerButton } from "../../components/ui/DangerButton";
import { useAttachmentPanel } from "../../components/attachmentPanelStore";
import { authStore } from "../../authStore";
import { resetDraftMemory } from "../Chat";
import type { LocalDataClearResult } from "../../api";
import {
  SettingsCard,
  SettingsInlineError,
  SettingsNotice,
  SettingsRow,
  SettingsSections,
  SettingsSection,
  SettingsSkeletonRows,
} from "../../components/settings/SettingsLayout";

/** 字节数展示。 */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

type ClearableKind = "cache" | "temporary" | "history_logs";

/**
 * 本地数据页（US-CLI-52；§11.18.6）。
 *
 * 缓存、临时文件、历史日志可分别清理；当前账号本地数据是独立危险操作
 * （DangerButton 二次确认，默认焦点在取消）。旧能力导入入口已整链退役（US-CLI-48）。
 */
export function DataPage() {
  const [pending, setPending] = useState<ClearableKind | null>(null);
  const [result, setResult] = useState<LocalDataClearResult | null>(null);
  const navigate = useNavigate();
  const { resetDock } = useAttachmentPanel();

  const view = useLocalData();
  const clear = useClearLocalData();
  const runClear = (kind: string) => {
    clear.mutate(kind, {
      onSuccess: (value) => {
        setResult(value);
        setPending(null);
        if (value.logged_out === true) {
          // 账号本地数据已清除：清本机内存草稿/附件授权/查询缓存并回登录页
          window.dispatchEvent(new Event("uw:local-data-clear-changed"));
          window.uwork.attachments?.clearOwner?.();
          resetDraftMemory();
          resetDock();
          authStore.set(null);
          authStore.setRestoreStatus("logged_out");
          navigate("/login", { replace: true });
        } else if (value.requires_recovery === true) {
          // 清除记录已持久化但未成功：主进程已挂起该账号，交由登录前恢复面继续/停止
          window.dispatchEvent(new Event("uw:local-data-clear-changed"));
          window.uwork.attachments?.clearOwner?.();
          resetDraftMemory();
          resetDock();
          authStore.set(null);
          authStore.setRestoreStatus("logged_out");
          navigate("/login", { replace: true });
        }
      },
      onError: () => setPending(null),
    });
  };

  if (view.isPending) {
    return (
      <SettingsSections data-testid="local-data-page">
        <SettingsCard><SettingsSkeletonRows rows={3} /></SettingsCard>
      </SettingsSections>
    );
  }
  if (view.isError || view.data === undefined) {
    return (
      <SettingsSections data-testid="local-data-page">
        <SettingsCard>
          <SettingsRow
            title="本地数据"
            control={<SettingsInlineError onRetry={() => void view.refetch()}>本地数据统计失败，请稍后重试。</SettingsInlineError>}
          />
        </SettingsCard>
      </SettingsSections>
    );
  }

  const data = view.data;
  const accountCategory = data.categories.find((item) => item.kind === "account");
  const singleKinds = data.categories.filter(
    (item): item is typeof item & { kind: ClearableKind } => item.kind !== "account",
  );

  return (
    <SettingsSections data-testid="local-data-page">
      <SettingsSection title="可清理数据">
        <SettingsCard>
          {singleKinds.map((category) => (
            <SettingsRow
              key={category.kind}
              data-testid={`local-data-${category.kind}`}
              title={category.label}
              description={(
                <>
                  <span>
                    {category.files === 0
                      ? "暂无可清理内容。"
                      : `已占用 ${formatBytes(category.bytes)}（${category.files} 个文件）`}
                    {category.skipped > 0 && ` · 已占用或不可读而跳过 ${category.skipped} 项`}
                  </span>
                  {category.reason !== undefined && (
                    <p className="uw-settings-inline-note">{category.reason}</p>
                  )}
                </>
              )}
              control={(
                <Button
                  disabled={!category.clearable || clear.isPending}
                  onClick={() => setPending(category.kind)}
                >
                  清理
                </Button>
              )}
            />
          ))}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="当前账号本地数据">
        <SettingsCard>
          <SettingsRow
            data-testid="local-data-account"
            title="清除当前账号本地数据"
            description={accountCategory?.reason !== undefined ? accountCategory.reason : undefined}
            control={(
              <DangerButton
                disabled={!accountCategory?.clearable || clear.isPending}
                confirmTitle="确认清除当前账号本地数据"
                confirmDescription={(
                  <>
                    <p>
                      将清除当前账号在本机的会话与空间配置、记忆、知识库原始文件与索引、
                      账号私有能力、自定义模型与连接器密文，以及该账号的已读位置与通知去重状态。
                    </p>
                    <p>
                      保留：所有任务工作文件、其他账号数据、共享能力、设备安装记录与设备身份、
                      云端账号与权益（账号、订阅、积分、订单、组织关系与审计）。
                    </p>
                    <p>执行前会先核验无执行中或待确认的任务。</p>
                  </>
                )}
                okText="确认清除"
                onConfirm={() => runClear("account")}
              >
                清除当前账号本地数据…
              </DangerButton>
            )}
          />
        </SettingsCard>
        <p className="uw-settings-footnote">
          仅清除当前账号在本机的数据；任务工作文件、其他账号、共享能力与云端权益保留。
        </p>
      </SettingsSection>
      {result !== null && (
        <div data-testid="local-data-result">
          <SettingsNotice
            tone={result.failed > 0 ? "warning" : "success"}
            title={result.failed > 0 ? "清理部分失败" : "清理完成"}
          >
            {`已清理 ${result.cleared_files} 个文件（${formatBytes(result.cleared_bytes)}），跳过 ${result.skipped} 项，失败 ${result.failed} 项。${result.message ?? ""}`}
          </SettingsNotice>
        </div>
      )}
      {clear.isError && (
        <SettingsInlineError>
          清理失败，请稍后重试
        </SettingsInlineError>
      )}
      <Modal
        open={pending !== null}
        title="确认清理"
        okText="确认清理"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ autoFocus: true }}
        onOk={() => { if (pending !== null) runClear(pending); }}
        onCancel={() => setPending(null)}
      >
        <p className="uw-settings-footnote">只清理本产品专用目录内未被占用的可重建文件。</p>
      </Modal>
    </SettingsSections>
  );
}
