import { useEffect, useState } from "react";
import { Alert, Button, Card, Modal, Space, Typography } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { UPDATER_STATUS_KEY, useUpdaterStatus } from "../../queries/updater";

type CheckState = "idle" | "checking" | "up-to-date" | "available" | "silent-skip" | "failed";
type DownloadState = "idle" | "downloading" | "ready" | "rejected";

export function AboutPage() {
  const queryClient = useQueryClient();
  const { data: status } = useUpdaterStatus();
  const last = (status as { last?: { status?: string; version?: string; notes?: string; reason?: string; pending?: boolean } } | undefined)?.last;
  const [checkState, setCheckState] = useState<CheckState>("idle");
  const [available, setAvailable] = useState<{ version: string; notes: string } | null>(null);
  const [downloadState, setDownloadState] = useState<DownloadState>("idle");
  const [downloaded, setDownloaded] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  useEffect(() => {
    const off = window.uwork.updater.onEvent((updateEvent) => {
      if (updateEvent.event === "update-available") {
        setAvailable({
          version: String(updateEvent.payload.version ?? ""),
          notes: String(updateEvent.payload.notes ?? ""),
        });
      }
      void queryClient.invalidateQueries({ queryKey: UPDATER_STATUS_KEY });
    });
    return off;
  }, [queryClient]);
  // 进入页面时按主进程状态恢复（离开再返回不丢检查/下载结果）
  useEffect(() => {
    if (last === undefined) return;
    if (last.status === "available" && last.version !== undefined) {
      setAvailable({ version: last.version, notes: last.notes ?? "" });
      if (checkState === "idle" || checkState === "checking") setCheckState("available");
    }
    if (last.status === "up-to-date" && checkState === "idle") setCheckState("up-to-date");
    if (last.status === "silent-skip" && checkState === "idle") setCheckState("silent-skip");
    if (last.status === "ready" && last.version !== undefined) {
      setDownloaded(last.version);
      setDownloadState("ready");
    }
    if (last.status === "rejected") {
      setReason(last.reason ?? "更新下载被拒");
      setDownloadState("rejected");
    }
  }, [last, checkState]);
  const checkNow = async () => {
    setCheckState("checking");
    try {
      const result = await window.uwork.updater.checkNow() as { status: string; version?: string; notes?: string };
      if (result.status === "available") {
        setAvailable({ version: result.version ?? "", notes: result.notes ?? "" });
        setCheckState("available");
      } else setCheckState(result.status === "up-to-date" ? "up-to-date" : result.status === "silent-skip" ? "silent-skip" : "failed");
    } catch { setCheckState("failed"); }
    void queryClient.invalidateQueries({ queryKey: UPDATER_STATUS_KEY });
  };
  const download = async () => {
    setDownloadState("downloading");
    setReason(null);
    try {
      const result = await window.uwork.updater.download() as { status: string; version?: string; reason?: string };
      if (result.status === "ready") { setDownloaded(result.version ?? ""); setDownloadState("ready"); }
      else { setReason(result.reason ?? "更新下载被拒"); setDownloadState("rejected"); }
    } catch (error) { setReason(String(error)); setDownloadState("rejected"); }
    void queryClient.invalidateQueries({ queryKey: UPDATER_STATUS_KEY });
  };
  const install = async () => {
    setConfirmOpen(false);
    setInstallError(null);
    try {
      const result = await window.uwork.updater.installConfirmed() as { status?: string; reason?: string };
      if (result.status === "rejected" || result.status === "failed") {
        setInstallError(result.reason ?? "更新安装校验失败");
      }
    } catch (error) {
      setInstallError(error instanceof Error ? error.message : "更新安装失败");
    } finally {
      void queryClient.invalidateQueries({ queryKey: UPDATER_STATUS_KEY });
    }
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
      {installError !== null && <Alert data-testid="update-install-error" className="uw-update-alert" type="error" title="未开始安装" description={installError} />}
      <Modal open={confirmOpen} title="确认安装更新" okText="退出并安装" cancelText="稍后"
        onOk={() => void install()} onCancel={() => setConfirmOpen(false)}>
        <Typography.Paragraph>
          确认后将先检查未保存文件与正在运行的任务，并重验更新包签名与摘要；通过后退出应用并拉起安装器。
          本地数据与账号数据不受影响。
        </Typography.Paragraph>
      </Modal>
    </Card>
  );
}
