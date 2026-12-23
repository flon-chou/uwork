import { useEffect, useState } from "react";
import { Alert, Button, Card, Checkbox, Input, Space, Switch, Typography } from "antd";
import {
  useNotifications,
  useSetNotifications,
  useTestNotification,
} from "../../queries/basicSettings";

/** 通知类型展示名（与 §11.18.4 类型枚举一一对应）。 */
const TYPE_LABELS: Record<string, string> = {
  task_completed: "任务完成",
  task_failed: "任务失败",
  capability_update: "能力与应用更新",
  expert_changed: "专家定义变更",
  billing: "积分与套餐提醒",
};

const TYPE_ORDER = ["task_completed", "task_failed", "capability_update", "expert_changed", "billing"];

/**
 * 通知页（US-CLI-57；§11.18.4）。
 *
 * 总开关、分类、免打扰与测试通知都接同一真实投递链：
 * 测试通知同样受开关与免打扰约束，不绕过；系统权限状态如实呈现，不伪造已授权。
 */
export function NotificationsPage() {
  const { data, isPending, error } = useNotifications();
  const setNotifications = useSetNotifications();
  const testNotification = useTestNotification();
  const [dndEnabled, setDndEnabled] = useState(false);
  const [start, setStart] = useState("22:00");
  const [end, setEnd] = useState("08:00");

  useEffect(() => {
    if (data === undefined) return;
    setDndEnabled(data.dnd_window !== null);
    if (data.dnd_window !== null) {
      setStart(data.dnd_window.start);
      setEnd(data.dnd_window.end);
    }
  }, [data]);

  if (isPending) {
    return <Card><Typography.Text role="status">正在读取通知设置…</Typography.Text></Card>;
  }
  if (error !== null || data === undefined) {
    return (
      <Card>
        <Alert type="error" title="通知设置读取失败" description="请稍后重试。" showIcon />
      </Card>
    );
  }

  const enabledTypes = data.enabled_types;
  const toggleType = (type: string, checked: boolean) => {
    const next = checked
      ? TYPE_ORDER.filter((item) => item === type || enabledTypes.includes(item))
      : enabledTypes.filter((item) => item !== type);
    setNotifications.mutate({ enabled_types: next });
  };

  return (
    <Card data-testid="notifications-settings">
      <Space orientation="vertical" size="large" className="uw-basic-stack">
        <div>
          <Typography.Title level={5}>通知总开关</Typography.Title>
          <Switch
            aria-label="通知总开关"
            checked={data.enabled}
            onChange={(checked) => setNotifications.mutate({ enabled: checked })}
          />
          {!data.supported && (
            <Alert
              className="uw-basic-note"
              type="warning"
              title="当前系统不支持系统通知"
              description="系统通知能力不可用时，任务状态仍会在应用内显示。"
              showIcon
            />
          )}
          {setNotifications.isError && (
            <Alert className="uw-basic-note" type="error" title="通知设置保存失败" showIcon />
          )}
        </div>

        <div>
          <Typography.Title level={5}>通知类型</Typography.Title>
          <Space orientation="vertical">
            {TYPE_ORDER.map((type) => (
              <Checkbox
                key={type}
                aria-label={TYPE_LABELS[type]}
                checked={enabledTypes.includes(type)}
                disabled={!data.enabled}
                onChange={(event) => toggleType(type, event.target.checked)}
              >
                {TYPE_LABELS[type]}
              </Checkbox>
            ))}
          </Space>
        </div>

        <div>
          <Typography.Title level={5}>免打扰</Typography.Title>
          <Space wrap>
            <Switch
              aria-label="启用免打扰"
              checked={dndEnabled}
              onChange={(checked) => {
                setDndEnabled(checked);
                setNotifications.mutate({ dnd_window: checked ? { start, end } : null });
              }}
            />
            <Input
              aria-label="免打扰开始时间"
              value={start}
              disabled={!dndEnabled}
              onChange={(event) => setStart(event.target.value)}
              placeholder="22:00"
              className="uw-basic-time"
            />
            <Typography.Text>至</Typography.Text>
            <Input
              aria-label="免打扰结束时间"
              value={end}
              disabled={!dndEnabled}
              onChange={(event) => setEnd(event.target.value)}
              placeholder="08:00"
              className="uw-basic-time"
            />
            <Button
              disabled={!dndEnabled}
              onClick={() => setNotifications.mutate({ dnd_window: { start, end } })}
            >
              应用时段
            </Button>
          </Space>
          <Typography.Paragraph type="secondary">
            免打扰时段内不投递任何通知，也不会在恢复后补发历史提醒。
          </Typography.Paragraph>
        </div>

        <div>
          <Typography.Title level={5}>测试通知</Typography.Title>
          <Button
            loading={testNotification.isPending}
            onClick={() => testNotification.mutate()}
          >
            发送测试通知
          </Button>
          {testNotification.isSuccess && (
            <Typography.Paragraph
              role="status"
              type={testNotification.data.delivered ? "secondary" : "warning"}
            >
              {testNotification.data.delivered
                ? "测试通知已投递。"
                : `测试通知未投递（${testNotification.data.reason ?? "unknown"}）。若已关闭通知或处于免打扰时段，属正常表现。`}
            </Typography.Paragraph>
          )}
          {testNotification.isError && (
            <Alert type="error" title="测试通知发送失败" showIcon />
          )}
        </div>
      </Space>
    </Card>
  );
}
