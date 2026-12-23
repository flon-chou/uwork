import { useEffect, useState } from "react";
import { Alert, Button, Card, Modal, Space, Typography } from "antd";
import { useNavigate } from "react-router";
import type { LocalDataClearOperation } from "../api";

/**
 * 本地数据清除恢复面（US-CLI-52；§11.18.6）。
 *
 * 位于**登录守卫之前**：有待完成的清除操作时，不要求重新登录被阻断的账号，
 * 只接受原操作 ID，不允许页面更换清除账号或任意路径。
 */
export function LocalDataRecovery() {
  const [operation, setOperation] = useState<LocalDataClearOperation | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    const bridge = window.uwork.localData;
    if (bridge === undefined) {
      setLoaded(true);
      return;
    }
    const reload = (): void => {
      void bridge.getClear()
        .then((value) => setOperation(value))
        .catch(() => setError("读取清除操作记录失败"))
        .finally(() => setLoaded(true));
    };
    reload();
    window.addEventListener("uw:local-data-clear-changed", reload);
    return () => window.removeEventListener("uw:local-data-clear-changed", reload);
  }, []);

  if (!loaded || operation === null) return null;
  if (dismissed && operation.status === "stopped") return null;

  const bridge = window.uwork.localData;
  if (bridge === undefined) return null;

  const continueClear = async () => {
    setBusy(true);
    setError(null);
    try {
      await bridge.continueClear(operation.operation_id);
      setOperation(await bridge.getClear());
    } catch (err) {
      setError(err instanceof Error ? err.message : "继续清除失败");
    } finally {
      setBusy(false);
    }
  };

  const stopClear = async () => {
    setBusy(true);
    setError(null);
    try {
      await bridge.stopClear(operation.operation_id);
      setOperation(await bridge.getClear());
      setStopOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "停止清除失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      data-testid="local-data-recovery"
      title="上次清除本地数据未完成"
      className="uw-recovery-card"
    >
      <Space orientation="vertical" size="large" className="uw-basic-stack">
        <Typography.Paragraph>
          该账号的本地数据清除在完成前中断。为避免恢复旧账号或重建空库，账号不会自动登录。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary">
          剩余范围：{operation.categories.join("、")}（阶段：{operation.phase}）。
          任务工作文件、其他账号、共享能力与云端权益不受影响。
        </Typography.Paragraph>
        {operation.status === "stopped" && (
          <Alert
            className="uw-basic-note"
            type="warning"
            title="该清除操作已停止"
            description="剩余数据已保留。需由你主动重新认证后才能再次清除。"
            showIcon
          />
        )}
        {error !== null && <Alert type="error" title="操作失败" description={error} showIcon />}
        <Space>
          <Button
            type="primary"
            loading={busy}
            disabled={operation.status === "stopped"}
            onClick={() => void continueClear()}
          >
            继续清除
          </Button>
          <Button loading={busy} onClick={() => setStopOpen(true)}>停止清除并保留剩余</Button>
          {operation.status === "stopped" && (
            <Button
              type="primary"
              onClick={() => {
                setDismissed(true);
                navigate("/login", { replace: true });
              }}
            >
              前往登录重新认证
            </Button>
          )}
        </Space>
      </Space>
      <Modal
        open={stopOpen}
        title="确认停止清除"
        okText="停止并保留"
        cancelText="继续清除"
        onOk={() => void stopClear()}
        onCancel={() => setStopOpen(false)}
      >
        <Typography.Paragraph>
          停止后剩余数据保留，该账号不会自动恢复；需由你主动重新认证后才能再次清除。
        </Typography.Paragraph>
      </Modal>
    </Card>
  );
}
