import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Modal, Space, Typography } from "antd";

export function AboutPage() {
  const { data: status } = useQuery({
    queryKey: ["updater-status"],
    staleTime: Infinity,
    queryFn: () =>
      (window.uwork.updater as { status?: () => Promise<{ version: string; channel: string }> } | undefined)?.status?.() ??
        Promise.resolve({ version: "—", channel: "stable" }),
  });
  const [available, setAvailable] = useState<{ version: string; notes: string } | null>(null);
  const [downloaded, setDownloaded] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    const off = (window.uwork.updater as { onEvent?: (listener: (event: { event: string; payload: Record<string, unknown> }) => void) => () => void } | undefined)?.onEvent?.((event) => {
      if (event.event === "update-available") {
        setAvailable({
          version: String(event.payload.version ?? ""),
          notes: String(event.payload.notes ?? ""),
        });
      }
    });
    return off;
  }, []);

  const checkNow = async () => {
    setChecking(true);
    try {
      const result = (await window.uwork.updater.checkNow()) as {
        status: string;
        version?: string;
        notes?: string;
      };
      if (result.status === "available") {
        setAvailable({ version: result.version ?? "", notes: result.notes ?? "" });
      }
    } finally {
      setChecking(false);
    }
  };

  const download = async () => {
    const result = (await window.uwork.updater.download()) as { status: string; version?: string };
    if (result.status === "ready") setDownloaded(result.version ?? "");
  };

  return (
    <div data-testid="about-update">
      <Typography.Paragraph strong>关于与更新</Typography.Paragraph>
      <Typography.Paragraph>
        当前版本 {status?.version ?? "…"} · 更新通道 {status?.channel ?? "stable"}（MVP 仅 stable 通道）
      </Typography.Paragraph>
      <Button onClick={() => void checkNow()} loading={checking}>检查更新</Button>
      {available !== null && (
        <Alert data-testid="update-available" style={{ marginTop: 12 }} type="info" showIcon
          message={`发现新版本 ${available.version}`}
          description={
            <Space direction="vertical">
              <Typography.Text>{available.notes || "（无版本说明）"}</Typography.Text>
              <Button onClick={() => void download()}>下载更新</Button>
            </Space>
          }
        />
      )}
      {downloaded !== null && (
        <Alert data-testid="update-ready" style={{ marginTop: 12 }} type="success" showIcon
          message={`新版本 ${downloaded} 已下载（已通过平台签名与完整性校验）`}
          action={<Button type="primary" onClick={() => setConfirmOpen(true)}>安装更新</Button>}
        />
      )}
      <Modal open={confirmOpen} title="确认安装更新" okText="退出并安装" cancelText="稍后"
        onOk={() => void window.uwork.updater.installConfirmed()} onCancel={() => setConfirmOpen(false)}>
        <Typography.Paragraph>
          确认后将退出应用并拉起已通过验签的安装器完成升级；本地数据与账号数据不受影响，
          安装失败可保留旧版重试。
        </Typography.Paragraph>
      </Modal>
    </div>
  );
}
