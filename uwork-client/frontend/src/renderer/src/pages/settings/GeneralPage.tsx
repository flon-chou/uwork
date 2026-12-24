import { Select, Switch } from "antd";
import {
  useGeneralSettings,
  useSetCloseAction,
  useSetOpenAtLogin,
} from "../../queries/basicSettings";
import {
  SettingsCard,
  SettingsInlineError,
  SettingsRow,
  SettingsSections,
  SettingsSection,
  SettingsSkeletonRows,
} from "../../components/settings/SettingsLayout";

/**
 * 通用页（US-CLI-55；§11.18.1/§11.18.2）。
 *
 * 关闭行为与开机启动都以主进程读回的系统实际状态为准：
 * 本地选中态不等于系统已启用（开发态下开机启动不可写，界面如实说明）。
 */
export function GeneralPage() {
  const { data, isPending, error, refetch } = useGeneralSettings();
  const setCloseAction = useSetCloseAction();
  const setOpenAtLogin = useSetOpenAtLogin();

  if (isPending) {
    return (
      <SettingsSections>
        <SettingsSection title="窗口与启动">
          <SettingsCard data-testid="general-settings">
            <SettingsSkeletonRows rows={2} />
          </SettingsCard>
        </SettingsSection>
      </SettingsSections>
    );
  }
  if (error !== null || data === undefined) {
    return (
      <SettingsSections>
        <SettingsSection title="窗口与启动">
          <SettingsCard data-testid="general-settings">
            <SettingsRow
              title="通用设置"
              control={
                <SettingsInlineError onRetry={() => void refetch()}>
                  通用设置读取失败
                </SettingsInlineError>
              }
            />
          </SettingsCard>
        </SettingsSection>
      </SettingsSections>
    );
  }

  const openAtLogin = data.open_at_login;
  return (
    <SettingsSections>
      <SettingsSection title="窗口与启动">
      <SettingsCard data-testid="general-settings">
        <SettingsRow
          title="关闭窗口时"
          description={(
            <>
              <p className="uw-settings-inline-note">
                选择后台运行时，关闭窗口不会中断正在执行的任务；退出前会汇总未保存文件与任务状态并请你确认。
              </p>
              {setCloseAction.isError && (
                <SettingsInlineError
                  onRetry={() => setCloseAction.mutate(setCloseAction.variables ?? data.close_action)}
                >
                  关闭行为保存失败，请重试。
                </SettingsInlineError>
              )}
            </>
          )}
          control={(
            <Select
              id="general-close-action"
              aria-label="关闭窗口时"
              value={data.close_action}
              loading={setCloseAction.isPending}
              disabled={setCloseAction.isPending}
              onChange={(value) => setCloseAction.mutate(value)}
              options={[
                { value: "background", label: "在后台继续运行（可从托盘唤起）" },
                { value: "quit", label: "退出应用" },
              ]}
            />
          )}
        />
        <SettingsRow
          title="开机自动启动"
          description={(
            <>
              <p className="uw-settings-inline-note">登录系统时自动启动应用。</p>
              {!openAtLogin.supported && (
                <p className="uw-settings-inline-note">
                  当前版本不支持修改开机启动：开发运行形态不写入系统启动项；安装版可在系统设置中调整。
                </p>
              )}
              {openAtLogin.supported && openAtLogin.requires_approval && (
                <p className="uw-settings-inline-note uw-settings-warning-text">
                  系统尚未确认开机启动：需要在系统设置中允许本应用在登录时启动。
                </p>
              )}
              {setOpenAtLogin.isError && (
                <SettingsInlineError
                  onRetry={() => setOpenAtLogin.mutate(setOpenAtLogin.variables ?? openAtLogin.enabled)}
                >
                  开机启动设置失败，系统状态未改变，请重试。
                </SettingsInlineError>
              )}
            </>
          )}
          control={(
            <Switch
              aria-label="开机自动启动"
              checked={openAtLogin.enabled}
              disabled={!openAtLogin.supported || setOpenAtLogin.isPending}
              onChange={(checked) => setOpenAtLogin.mutate(checked)}
            />
          )}
        />
      </SettingsCard>
      </SettingsSection>
    </SettingsSections>
  );
}
