import { Alert, Button, Card, Space, Typography } from "antd";
import {
  useChooseDefaultDirectory,
  useOpenDirectory,
  useResetDefaultDirectory,
  useStorageSettings,
} from "../../queries/basicSettings";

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
 * 展示应用数据目录与新任务默认文件位置的真实路径与占用；
 * 更改默认目录只影响之后创建的任务，既有任务目录不变。
 */
export function StoragePage() {
  const { data, isPending, error } = useStorageSettings();
  const choose = useChooseDefaultDirectory();
  const reset = useResetDefaultDirectory();
  const open = useOpenDirectory();

  if (isPending) {
    return <Card><Typography.Text role="status">正在读取存储信息…</Typography.Text></Card>;
  }
  if (error !== null || data === undefined) {
    return (
      <Card>
        <Alert type="error" title="存储信息读取失败" description="请稍后重试。" showIcon />
      </Card>
    );
  }

  const usage = data.usage;
  const appUsage = data.application_usage;
  return (
    <Card data-testid="storage-settings">
      <Space orientation="vertical" size="large" className="uw-basic-stack">
        <div>
          <Typography.Title level={5}>新任务的默认文件位置</Typography.Title>
          <Typography.Paragraph>
            之后新建的任务与文件将写入该目录（按账号与空间隔离）。已有任务的文件位置保持不变，不会被移动或删除。
          </Typography.Paragraph>
          {data.config_corrupt === true && (
            <Alert
              className="uw-basic-note"
              type="error"
              title="设备设置文件损坏，默认位置尚未确认"
              description={
                data.recovered_storage_path !== undefined
                  ? `已从损坏原文中保留原目录；请确认或重新选择后生效。新任务在确认前不会创建。`
                  : "请重新选择目录或恢复默认后再新建任务；原配置文件未被覆盖。"
              }
              showIcon
            />
          )}
          <Typography.Paragraph>
            {data.default_base_path === "" ? (
              <Typography.Text type="danger" data-testid="storage-default-path">未确认</Typography.Text>
            ) : (
              <Typography.Text code data-testid="storage-default-path">{data.default_base_path}</Typography.Text>
            )}
          </Typography.Paragraph>
          <Space wrap>
            <Button
              loading={choose.isPending}
              onClick={() => choose.mutate()}
            >
              更改位置…
            </Button>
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
          </Space>
          {choose.isSuccess && choose.data.canceled && (
            <Typography.Paragraph type="secondary">已取消选择，位置未改变。</Typography.Paragraph>
          )}
          {choose.isSuccess && choose.data.error !== undefined && (
            <Alert
              className="uw-basic-note"
              type="error"
              title="位置保存失败"
              description={choose.data.error}
              showIcon
            />
          )}
          {choose.isError && (
            <Alert
              className="uw-basic-note"
              type="error"
              title="位置保存失败"
              description="所选位置不可用，请另选一个目录。"
              showIcon
            />
          )}
          {reset.isError && (
            <Alert className="uw-basic-note" type="error" title="恢复默认失败" showIcon />
          )}
        </div>

        <div>
          <Typography.Title level={5}>占用情况</Typography.Title>
          <Typography.Paragraph data-testid="storage-default-usage">
            {usage.path === ""
              ? "默认位置尚未确认"
              : usage.exists
                ? `默认位置已占用 ${formatBytes(usage.bytes)}（${usage.files} 个文件）`
                : "默认位置尚未创建（将在首次新建任务时创建）"}
          </Typography.Paragraph>
          <Typography.Paragraph data-testid="storage-app-usage">
            {appUsage.exists
              ? `应用数据目录已占用 ${formatBytes(appUsage.bytes)}（${appUsage.files} 个文件）`
              : "应用数据目录尚不存在"}
          </Typography.Paragraph>
          {usage.error !== undefined && (
            <Alert
              className="uw-basic-note"
              type="warning"
              title="默认位置占用统计失败"
              description="可能是权限受限；不影响目录本身的使用。"
              showIcon
            />
          )}
        </div>

        <div>
          <Typography.Title level={5}>应用数据目录</Typography.Title>
          <Typography.Paragraph>
            <Typography.Text code data-testid="storage-app-path">{data.application_data_path}</Typography.Text>
          </Typography.Paragraph>
          <Button loading={open.isPending} onClick={() => open.mutate("application")}>打开目录</Button>
        </div>
      </Space>
    </Card>
  );
}
