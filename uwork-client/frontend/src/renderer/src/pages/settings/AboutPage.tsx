import { useEffect, useState } from "react";
import { Alert, Button, Card, Modal, Space, Typography } from "antd";
import { useUpdaterStatus } from "../../queries/updater";

type CheckState = "idle" | "checking" | "up-to-date" | "available" | "silent-skip" | "failed";
type DownloadState = "idle" | "downloading" | "ready" | "rejected";

export function AboutPage() {
  const { data: status } = useUpdaterStatus();
  const [checkState, setCheckState] = useState<CheckState>("idle");
  const [available, setAvailable] = useState<{ version: string; notes: string } | null>(null);
  const [downloadState, setDownloadState] = useState<DownloadState>("idle");
  const [downloaded, setDownloaded] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  useEffect(() => {
    const off = window.uwork.updater.onEvent((updateEvent) => {
      if (updateEvent.event === "update-available") setAvailable({ version: String(updateEvent.payload.version ?? ""), notes: String(updateEvent.payload.notes ?? "") });
    });
    return off;
  }, []);
  const checkNow = async () => {
    setCheckState("checking");
    try {
      const result = await window.uwork.updater.checkNow() as { status: string; version?: string; notes?: string };
      if (result.status === "available") {
        setAvailable({ version: result.version ?? "", notes: result.notes ?? "" });
        setCheckState("available");
      } else setCheckState(result.status === "up-to-date" ? "up-to-date" : result.status === "silent-skip" ? "silent-skip" : "failed");
    } catch { setCheckState("failed"); }
  };
  const download = async () => {
    setDownloadState("downloading");
    setReason(null);
    try {
      const result = await window.uwork.updater.download() as { status: string; version?: string; reason?: string };
      if (result.status === "ready") { setDownloaded(result.version ?? ""); setDownloadState("ready"); }
      else { setReason(result.reason ?? "更新下载被拒"); setDownloadState("rejected"); }
    } catch (error) { setReason(String(error)); setDownloadState("rejected"); }
  };
  return (
    <Card data-testid="about-update" title="版本与更新">
      <Typography.Paragraph>当前版本 {status?.version ?? "…"} · 更新通道 {status?.channel ?? "stable"}</Typography.Paragraph>
      <Button loading={checkState === "checking"} onClick={() => void checkNow()}>检查更新</Button>
      {checkState === "checking" && <Typography.Text role="status">正在检查更新…</Typography.Text>}
      {checkState === "up-to-date" && <Alert type="success" title="已是最新版本" />}
      {checkState === "silent-skip" && <Alert type="info" title="暂未配置更新源" description="当前版本可继续使用，配置更新源后可检查新版本。" />}
      {checkState === "failed" && <Alert type="error" title="检查更新失败" description="请稍后重试。" />}
      {available !== null && <Alert data-testid="update-available" className="uw-update-alert" type="info" title={`发现新版本 ${available.version}`}
        description={<Space orientation="vertical"><Typography.Text>{available.notes || "无版本说明"}</Typography.Text><Button loading={downloadState === "downloading"} onClick={() => void download()}>{downloadState === "downloading" ? "下载中…" : "下载更新"}</Button></Space>} />}
      {downloadState === "downloading" && <Typography.Text role="status">更新下载中…</Typography.Text>}
      {downloadState === "rejected" && <Alert type="error" title="更新下载被拒" description={reason} />}
      {downloaded !== null && <Alert data-testid="update-ready" className="uw-update-alert" type="success" title={`新版本 ${downloaded} 已下载`}
        description="更新包已通过平台签名与完整性校验。" action={<Button type="primary" onClick={() => setConfirmOpen(true)}>安装更新</Button>} />}
      <Modal open={confirmOpen} title="确认安装更新" okText="退出并安装" cancelText="稍后"
        onOk={() => void window.uwork.updater.installConfirmed()} onCancel={() => setConfirmOpen(false)}>
        <Typography.Paragraph>确认后将退出应用并拉起安装器；本地数据与账号数据不受影响。</Typography.Paragraph>
      </Modal>
    </Card>
  );
}
