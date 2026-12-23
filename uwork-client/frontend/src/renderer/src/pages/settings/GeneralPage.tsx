import { Alert, Card, Radio, Space, Switch, Typography } from "antd";
import {
  useGeneralSettings,
  useSetCloseAction,
  useSetOpenAtLogin,
} from "../../queries/basicSettings";

/**
 * 通用页（US-CLI-55；§11.18.1/§11.18.2）。
 *
 * 关闭行为与开机启动都以主进程读回的系统实际状态为准：
 * 本地选中态不等于系统已启用（开发态下开机启动不可写，界面如实说明）。
 */
export function GeneralPage() {
  const { data, isPending, error } = useGeneralSettings();
  const setCloseAction = useSetCloseAction();
  const setOpenAtLogin = useSetOpenAtLogin();

  if (isPending) {
    return <Card><Typography.Text role="status">正在读取通用设置…</Typography.Text></Card>;
  }
  if (error !== null || data === undefined) {
    return (
      <Card>
        <Alert type="error" title="通用设置读取失败" description="请检查本地配置后重试。" showIcon />
      </Card>
    );
  }

  const openAtLogin = data.open_at_login;
  return (
    <Card data-testid="general-settings">
      <Space orientation="vertical" size="large" className="uw-basic-stack">
        <div>
          <Typography.Title level={5}>关闭窗口时</Typography.Title>
          <Radio.Group
            aria-label="关闭窗口时"
            value={data.close_action}
            onChange={(event) => setCloseAction.mutate(event.target.value)}
            disabled={setCloseAction.isPending}
          >
            <Radio value="background">在后台继续运行（可从托盘唤起）</Radio>
            <Radio value="quit">退出应用</Radio>
          </Radio.Group>
          <Typography.Paragraph type="secondary">
            选择后台运行时，关闭窗口不会中断正在执行的任务；退出前会汇总未保存文件与任务状态并请你确认。
          </Typography.Paragraph>
          {setCloseAction.isError && (
            <Alert type="error" title="关闭行为保存失败" description="设置未生效，请重试。" showIcon />
          )}
        </div>

        <div>
          <Typography.Title level={5}>开机自动启动</Typography.Title>
          <Switch
            aria-label="开机自动启动"
            checked={openAtLogin.enabled}
            disabled={!openAtLogin.supported || setOpenAtLogin.isPending}
            onChange={(checked) => setOpenAtLogin.mutate(checked)}
          />
          {!openAtLogin.supported && (
            <Alert
              className="uw-basic-note"
              type="info"
              title="当前版本不支持修改开机启动"
              description="开发运行形态不写入系统启动项；安装版可在系统设置中调整。"
              showIcon
            />
          )}
          {openAtLogin.supported && openAtLogin.requires_approval && (
            <Alert
              className="uw-basic-note"
              type="warning"
              title="系统尚未确认开机启动"
              description="需要在系统设置中允许本应用在登录时启动。"
              showIcon
            />
          )}
          {setOpenAtLogin.isError && (
            <Alert type="error" title="开机启动设置失败" description="系统状态未改变，请重试。" showIcon />
          )}
        </div>

        <div>
          <Typography.Title level={5}>版本</Typography.Title>
          <Typography.Text data-testid="general-version">当前版本 {data.app_version}</Typography.Text>
        </div>
      </Space>
    </Card>
  );
}
