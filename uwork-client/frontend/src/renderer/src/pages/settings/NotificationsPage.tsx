import { useEffect, useState } from "react";
import { Button, Switch, Typography } from "antd";
import {
  useNotifications,
  useSetNotifications,
  useTestNotification,
} from "../../queries/basicSettings";
import { isValidDndWindow, parseClock } from "../../../../shared/basic-settings";
import { TimePickerField } from "../../components/ui/DateTimePicker";
import {
  SettingsCard,
  SettingsInlineError,
  SettingsRow,
  SettingsSections,
  SettingsSection,
  SettingsSkeletonRows,
} from "../../components/settings/SettingsLayout";

/** 通知类型展示名（与 §11.18.4 类型枚举一一对应）。 */
const TYPE_LABELS: Record<string, string> = {
  task_completed: "任务完成",
  task_failed: "任务失败",
  capability_update: "能力与应用更新",
  expert_changed: "专家定义变更",
  billing: "积分与套餐提醒",
};

const TYPE_ORDER = ["task_completed", "task_failed", "capability_update", "expert_changed", "billing"];

/** 主进程 DeliveryReason → 用户语言（未知兜底产品文案，不回显内部枚举）。 */
const DELIVERY_REASON_LABELS: Record<string, string> = {
  disabled: "通知总开关已关闭",
  type_off: "该类通知已关闭",
  dnd: "当前处于免打扰时段",
  duplicate: "同一事件已提醒过",
  unsupported: "当前系统不支持系统通知",
  no_state: "通知去重状态暂不可用",
  state_failed: "通知去重状态写入失败",
  foreground: "应用在前台时不发系统通知",
};

function deliveryReasonLabel(reason: string | undefined): string {
  if (reason !== undefined && DELIVERY_REASON_LABELS[reason] !== undefined) {
    return DELIVERY_REASON_LABELS[reason];
  }
  return "暂时无法投递系统通知";
}

function validateDndWindow(start: string, end: string): string | null {
  if (!isValidDndWindow({ start, end })) return "请选择有效的免打扰起止时间（HH:mm）。";
  const startMinutes = parseClock(start);
  const endMinutes = parseClock(end);
  if (startMinutes === null || endMinutes === null) return "请选择有效的免打扰起止时间（HH:mm）。";
  if (startMinutes === endMinutes) return "免打扰起止时间不能相同。";
  return null;
}

/**
 * 通知页（US-CLI-57；§11.18.4）。
 *
 * 总开关、分类、免打扰与测试通知都接同一真实投递链：
 * 测试通知同样受开关与免打扰约束，不绕过；系统权限状态如实呈现，不伪造已授权。
 * 免打扰主进程不做值域校验，页面必须拦住非法时间且不落盘。
 */
export function NotificationsPage() {
  const { data, isPending, error, refetch } = useNotifications();
  const setNotifications = useSetNotifications();
  const testNotification = useTestNotification();
  const [start, setStart] = useState("22:00");
  const [end, setEnd] = useState("08:00");
  const [dndError, setDndError] = useState<string | null>(null);

  useEffect(() => {
    if (data === undefined) return;
    if (data.dnd_window !== null) {
      setStart(data.dnd_window.start);
      setEnd(data.dnd_window.end);
    }
    setDndError(null);
  }, [data]);

  if (isPending) {
    return (
      <SettingsSections data-testid="notifications-settings">
        <SettingsCard><SettingsSkeletonRows rows={3} /></SettingsCard>
      </SettingsSections>
    );
  }
  if (error !== null || data === undefined) {
    return (
      <SettingsSections data-testid="notifications-settings">
        <SettingsCard>
          <SettingsRow
            title="通知设置"
            control={<SettingsInlineError onRetry={() => void refetch()}>通知设置读取失败</SettingsInlineError>}
          />
        </SettingsCard>
      </SettingsSections>
    );
  }

  const enabledTypes = data.enabled_types;
  const dndEnabled = data.dnd_window !== null;
  const toggleType = (type: string, checked: boolean) => {
    const next = checked
      ? TYPE_ORDER.filter((item) => item === type || enabledTypes.includes(item))
      : enabledTypes.filter((item) => item !== type);
    setNotifications.mutate({ enabled_types: next });
  };
  const saveDnd = (nextStart: string, nextEnd: string) => {
    const invalid = validateDndWindow(nextStart, nextEnd);
    if (invalid !== null) {
      setDndError(invalid);
      setStart(data.dnd_window?.start ?? "22:00");
      setEnd(data.dnd_window?.end ?? "08:00");
      return;
    }
    setDndError(null);
    setNotifications.mutate({ dnd_window: { start: nextStart, end: nextEnd } });
  };
  const retryLastSave = () => {
    if (setNotifications.variables !== undefined) setNotifications.mutate(setNotifications.variables);
  };

  return (
    <SettingsSections data-testid="notifications-settings">
      {setNotifications.isError && (
        <SettingsInlineError onRetry={retryLastSave}>通知设置保存失败，请重试。</SettingsInlineError>
      )}
      <SettingsSection title="通知">
        <SettingsCard>
          <SettingsRow
            title="通知总开关"
            description={!data.supported
              ? "当前系统不支持系统通知：系统通知能力不可用时，任务状态仍会在应用内显示。"
              : undefined}
            control={(
              <Switch
                aria-label="通知总开关"
                checked={data.enabled}
                loading={setNotifications.isPending}
                onChange={(checked) => setNotifications.mutate({ enabled: checked })}
              />
            )}
          />
          {TYPE_ORDER.map((type) => (
            <SettingsRow
              key={type}
              title={TYPE_LABELS[type]}
              description={!data.enabled ? "通知总开关已关闭，当前选择保留但不可调整。" : undefined}
              control={(
                <Switch
                  aria-label={TYPE_LABELS[type]}
                  checked={enabledTypes.includes(type)}
                  disabled={!data.enabled || setNotifications.isPending}
                  onChange={(checked) => toggleType(type, checked)}
                />
              )}
            />
          ))}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="免打扰">
        <SettingsCard>
          <SettingsRow
            title="免打扰"
            description={(
              <>
                <p className="uw-settings-inline-note">
                  免打扰时段内不投递任何通知，也不会在恢复后补发历史提醒。
                </p>
                {dndError !== null && (
                  <SettingsInlineError>{dndError}</SettingsInlineError>
                )}
              </>
            )}
            control={(
              <>
                <Switch
                  aria-label="启用免打扰"
                  checked={dndEnabled}
                  loading={setNotifications.isPending}
                  onChange={(checked) => {
                    if (!checked) {
                      setDndError(null);
                      setNotifications.mutate({ dnd_window: null });
                      return;
                    }
                    saveDnd(start, end);
                  }}
                />
                <TimePickerField
                  label="免打扰开始时间"
                  className="uw-settings-time"
                  value={start}
                  disabled={!dndEnabled || setNotifications.isPending}
                  onChange={(next) => {
                    setStart(next);
                    if (dndEnabled) saveDnd(next, end);
                  }}
                />
                <Typography.Text type="secondary">至</Typography.Text>
                <TimePickerField
                  label="免打扰结束时间"
                  className="uw-settings-time"
                  value={end}
                  disabled={!dndEnabled || setNotifications.isPending}
                  onChange={(next) => {
                    setEnd(next);
                    if (dndEnabled) saveDnd(start, next);
                  }}
                />
              </>
            )}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="测试">
        <SettingsCard>
          <SettingsRow
            title="测试通知"
            description={testNotification.isError
              ? <span className="uw-settings-inline-error" role="alert">测试通知发送失败</span>
              : testNotification.isSuccess
                ? (
                  <span role="status">
                    {testNotification.data.delivered
                      ? "测试通知已投递。"
                      : `测试通知未投递：${deliveryReasonLabel(testNotification.data.reason)}。`}
                  </span>
                )
                : undefined}
            control={(
              <Button
                loading={testNotification.isPending}
                onClick={() => testNotification.mutate()}
              >
                发送测试通知
              </Button>
            )}
          />
        </SettingsCard>
      </SettingsSection>
    </SettingsSections>
  );
}
