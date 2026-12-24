import { useEffect, useState } from "react";
import { Button, Modal } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { UPDATER_STATUS_KEY, useUpdaterStatus } from "../../queries/updater";
import { SettingsCard, SettingsRow, SettingsSections } from "../../components/settings/SettingsLayout";

type CheckState = "idle" | "checking" | "up-to-date" | "available" | "silent-skip" | "failed";
type DownloadState = "idle" | "downloading" | "ready" | "rejected";
interface UpdateLast {
  status?: string;
  version?: string;
  notes?: string;
  reason?: string;
  pending?: boolean;
}

export function AboutPage() {
  const queryClient = useQueryClient();
  const { data: status } = useUpdaterStatus();
  const statusView = status as { version?: string; channel?: string; last?: UpdateLast | null } | undefined;
  const last = statusView?.last ?? null;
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
  // 进入页面时按主进程状态恢复（离开再返回不丢检查/下载结果）；last 为 null 表示无历史记录
  useEffect(() => {
    if (last === null) return;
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
    <SettingsSections>
      <SettingsCard data-testid="about-update">
        <SettingsRow
          title="当前版本"
          description={`${statusView?.version ?? "…"} · 更新通道 ${statusView?.channel ?? "stable"}`}
          control={<Button loading={checkState === "checking"} onClick={() => void checkNow()}>检查更新</Button>}
        />
        {checkState === "checking" && (
          <SettingsRow title={<span role="status">正在检查更新…</span>} />
        )}
        {checkState === "up-to-date" && <SettingsRow title="已是最新版本" />}
        {checkState === "silent-skip" && (
          <SettingsRow
            title="暂未配置更新源"
            description="当前版本可继续使用，配置更新源后可检查新版本。"
          />
        )}
        {checkState === "failed" && (
          <SettingsRow
            title="检查更新失败"
            description={<span className="uw-settings-inline-error" role="alert">请稍后重试。</span>}
          />
        )}
        {available !== null && (
          <SettingsRow
            data-testid="update-available"
            title={`发现新版本 ${available.version}`}
            description={available.notes || "无版本说明"}
            control={(
              <Button loading={downloadState === "downloading"} onClick={() => void download()}>
                {downloadState === "downloading" ? "下载中…" : "下载更新"}
              </Button>
            )}
          />
        )}
        {downloadState === "downloading" && (
          <SettingsRow title={<span role="status">更新下载中…</span>} />
        )}
        {downloadState === "rejected" && (
          <SettingsRow
            title="更新下载被拒"
            description={<span className="uw-settings-inline-error" role="alert">{reason}</span>}
          />
        )}
        {downloaded !== null && (
          <SettingsRow
            data-testid="update-ready"
            title={`新版本 ${downloaded} 已下载`}
            description="更新包已通过平台签名与完整性校验。"
            control={<Button type="primary" onClick={() => setConfirmOpen(true)}>安装更新</Button>}
          />
        )}
        {installError !== null && (
          <SettingsRow
            data-testid="update-install-error"
            title="未开始安装"
            description={<span className="uw-settings-inline-error" role="alert">{installError}</span>}
          />
        )}
      </SettingsCard>
      <Modal open={confirmOpen} title="确认安装更新" okText="退出并安装" cancelText="稍后"
        onOk={() => void install()} onCancel={() => setConfirmOpen(false)}>
        <p className="uw-settings-footnote">
          确认后将先检查未保存文件与正在运行的任务，并重验更新包签名与摘要；通过后退出应用并拉起安装器。
          本地数据与账号数据不受影响。
        </p>
      </Modal>
    </SettingsSections>
  );
}
