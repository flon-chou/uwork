import { Button, Typography } from "antd";
import {
  useChooseDefaultDirectory,
  useOpenDirectory,
  useResetDefaultDirectory,
  useStorageSettings,
} from "../../queries/basicSettings";
import {
  SettingsCard,
  SettingsInlineError,
  SettingsNotice,
  SettingsRow,
  SettingsSections,
  SettingsSection,
  SettingsSkeletonRows,
} from "../../components/settings/SettingsLayout";

/** 字节数展示（目录占用）。 */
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

/**
 * 存储页（US-CLI-201；§11.18.5）。
 *
 * 上区展示应用数据目录与占用，下区管理新任务默认文件位置；
 * 更改默认目录只影响之后创建的任务，既有任务目录不变。
 */
export function StoragePage() {
  const { data, isPending, error, refetch } = useStorageSettings();
  const choose = useChooseDefaultDirectory();
  const reset = useResetDefaultDirectory();
  const open = useOpenDirectory();

  if (isPending) {
    return (
      <SettingsSections data-testid="storage-settings">
        <SettingsCard><SettingsSkeletonRows rows={2} /></SettingsCard>
      </SettingsSections>
    );
  }
  if (error !== null || data === undefined) {
    return (
      <SettingsSections data-testid="storage-settings">
        <SettingsCard>
          <SettingsRow
            title="存储信息"
            control={<SettingsInlineError onRetry={() => void refetch()}>存储信息读取失败</SettingsInlineError>}
          />
        </SettingsCard>
      </SettingsSections>
    );
  }

  const usage = data.usage;
  const appUsage = data.application_usage;
  return (
    <SettingsSections data-testid="storage-settings">
      <SettingsSection title="应用数据">
        <SettingsCard>
          <SettingsRow
            title="应用数据目录"
            description={(
              <>
                <p className="uw-settings-inline-note">
                  本地记录、能力与日志等应用数据保存在此目录，不等同于缓存。
                </p>
                <code className="uw-settings-path" data-testid="storage-app-path">
                  {data.application_data_path}
                </code>
                <p className="uw-settings-inline-note" data-testid="storage-app-usage">
                  {appUsage.exists
                    ? `应用数据目录已占用 ${formatBytes(appUsage.bytes)}（${appUsage.files} 个文件）`
                    : "应用数据目录尚不存在"}
                </p>
              </>
            )}
            control={(
              <Button
                loading={open.isPending}
                onClick={() => open.mutate("application")}
              >
                打开目录
              </Button>
            )}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="新任务默认文件位置">
        <SettingsCard>
          {data.config_corrupt === true && (
            <SettingsNotice tone="error" title="设备设置文件损坏，默认位置尚未确认">
              {data.recovered_storage_path !== undefined
                ? "已从损坏原文中保留原目录；请确认或重新选择后生效。新任务在确认前不会创建。"
                : "请重新选择目录或恢复默认后再新建任务；原配置文件未被覆盖。"}
            </SettingsNotice>
          )}
          <SettingsRow
            title="默认文件位置"
            description={(
              <>
                <p className="uw-settings-inline-note">
                  之后新建的任务与文件将写入该目录（按账号与空间隔离）。已有任务的文件位置保持不变，不会被移动或删除。
                </p>
                {data.default_base_path === "" ? (
                  <Typography.Text type="danger" data-testid="storage-default-path">未确认</Typography.Text>
                ) : (
                  <code className="uw-settings-path" data-testid="storage-default-path">
                    {data.default_base_path}
                  </code>
                )}
                <p className="uw-settings-inline-note" data-testid="storage-default-usage">
                  {usage.path === ""
                    ? "默认位置尚未确认"
                    : usage.exists
                      ? `默认位置已占用 ${formatBytes(usage.bytes)}（${usage.files} 个文件）`
                      : "默认位置尚未创建（将在首次新建任务时创建）"}
                </p>
                {usage.error !== undefined && (
                  <p className="uw-settings-inline-note uw-settings-warning-text">
                    默认位置占用统计失败：可能是权限受限，不影响目录本身的使用。
                  </p>
                )}
                {choose.isSuccess && choose.data.canceled && (
                  <p className="uw-settings-inline-note">已取消选择，位置未改变。</p>
                )}
                {choose.isSuccess && choose.data.error !== undefined && (
                  <SettingsInlineError>{choose.data.error}</SettingsInlineError>
                )}
                {choose.isError && (
                  <SettingsInlineError>位置保存失败：所选位置不可用，请另选一个目录。</SettingsInlineError>
                )}
                {reset.isError && (
                  <SettingsInlineError onRetry={() => reset.mutate()}>恢复默认失败，请重试。</SettingsInlineError>
                )}
              </>
            )}
            control={(
              <>
                <Button loading={choose.isPending} onClick={() => choose.mutate()}>更改位置…</Button>
                <Button
                  disabled={data.is_default}
                  loading={reset.isPending}
                  onClick={() => reset.mutate()}
                >
                  恢复默认
                </Button>
                <Button
                  disabled={data.default_base_path === ""}
                  loading={open.isPending}
                  onClick={() => open.mutate("default")}
                >
                  打开目录
                </Button>
              </>
            )}
          />
        </SettingsCard>
      </SettingsSection>
    </SettingsSections>
  );
}
