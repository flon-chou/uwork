/**
 * 设置页（阶段 5 T-d07 外观段；US-CLI-70）：外观三选一（light/dark/system），
 * 即时生效持久化无需重启；跟随系统解析 OS 偏好；token 单源见 theme.ts。
 * 泳道 c T-c03 将在本页追加「模型偏好」页签（共享文件串行合并）。
 * 负例红线：设置面不提供壁纸/拟态玻璃/自定义 CSS 注入入口（§11.1 键域只含 appearance.mode）。
 */

import { Alert, Button, Modal, Segmented, Space, Typography } from "antd";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { appearanceStore, useAppearanceMode } from "../appearanceStore";
import type { AppearanceMode } from "../theme";

const MODE_OPTIONS: Array<{ label: string; value: AppearanceMode }> = [
  { label: "浅色", value: "light" },
  { label: "深色", value: "dark" },
  { label: "跟随系统", value: "system" },
];

/** 关于与更新段（T-d08）：当前版本＋stable 通道展示＋手动检查/下载/确认安装。 */
function AboutAndUpdate() {
  const { data: status } = useQuery({
    queryKey: ["updater-status"],
    staleTime: Infinity,
    queryFn: () => window.uwork.updater.status(),
  });
  const [available, setAvailable] = useState<{ version: string; notes: string } | null>(null);
  const [downloaded, setDownloaded] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // 主进程推送的发现新版本事件（启动延迟/每日检查；发现仅提示）
  useEffect(() => {
    const off = window.uwork.updater.onEvent((event) => {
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
    if (result.status === "ready") {
      setDownloaded(result.version ?? "");
    }
  };

  return (
    <div data-testid="about-update">
      <Typography.Paragraph strong>关于与更新</Typography.Paragraph>
      <Typography.Paragraph>
        当前版本 {status?.version ?? "…"} · 更新通道 {status?.channel ?? "stable"}（MVP 仅 stable 通道）
      </Typography.Paragraph>
      <Button onClick={() => void checkNow()} loading={checking}>
        检查更新
      </Button>
      {available !== null && (
        <Alert
          data-testid="update-available"
          style={{ marginTop: 12 }}
          type="info"
          showIcon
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
        <Alert
          data-testid="update-ready"
          style={{ marginTop: 12 }}
          type="success"
          showIcon
          message={`新版本 ${downloaded} 已下载（已通过完整性校验）`}
          action={<Button type="primary" onClick={() => setConfirmOpen(true)}>安装更新</Button>}
        />
      )}
      <Modal
        open={confirmOpen}
        title="确认安装更新"
        okText="退出并安装"
        cancelText="稍后"
        onOk={() => void window.uwork.updater.installConfirmed()}
        onCancel={() => setConfirmOpen(false)}
      >
        <Typography.Paragraph>
          安装将退出应用并完成升级（自动保留回滚位）；本地数据与账号不受影响。
        </Typography.Paragraph>
      </Modal>
    </div>
  );
}

export function Settings() {
  const mode = useAppearanceMode();

  // 恢复持久化外观（settings.device.json → store；恢复失败保持默认 system）
  useEffect(() => {
    void window.uwork.settings.getAppearance().then((result) => {
      if (result.mode === "light" || result.mode === "dark" || result.mode === "system") {
        appearanceStore.set(result.mode);
      }
    });
  }, []);

  const change = (next: AppearanceMode) => {
    appearanceStore.set(next);
    void window.uwork.settings.setAppearance(next);
  };

  return (
    <div style={{ maxWidth: 720, margin: "0 auto", padding: 24 }}>
      <Typography.Title level={3}>设置</Typography.Title>
      <Space direction="vertical" style={{ width: "100%" }}>
        <div data-testid="appearance-mode">
          <Typography.Paragraph strong>外观</Typography.Paragraph>
          <Segmented
            aria-label="外观模式"
            options={MODE_OPTIONS}
            value={mode}
            onChange={(value) => change(value as AppearanceMode)}
          />
          <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
            浅色 / 深色 / 跟随系统（跟随系统时按操作系统外观即时解析）；变更即时生效并持久化，无需重启。
          </Typography.Paragraph>
        </div>
        {/* 阶段 5 T-d08：关于与更新（当前版本/通道/手动检查与安装确认） */}
        <AboutAndUpdate />
        {/* 泳道 c T-c03 挂接点：模型偏好页签（默认/自定义四控件） */}
      </Space>
    </div>
  );
}
