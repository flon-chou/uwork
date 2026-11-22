/**
 * 设置页（阶段 5 T-d07 外观段；US-CLI-70）：外观三选一（light/dark/system），
 * 即时生效持久化无需重启；跟随系统解析 OS 偏好；token 单源见 theme.ts。
 * 泳道 c T-c03 将在本页追加「模型偏好」页签（共享文件串行合并）。
 * 负例红线：设置面不提供壁纸/拟态玻璃/自定义 CSS 注入入口（§11.1 键域只含 appearance.mode）。
 */

import { Segmented, Space, Typography } from "antd";
import { useEffect } from "react";
import { appearanceStore, useAppearanceMode } from "../appearanceStore";
import type { AppearanceMode } from "../theme";

const MODE_OPTIONS: Array<{ label: string; value: AppearanceMode }> = [
  { label: "浅色", value: "light" },
  { label: "深色", value: "dark" },
  { label: "跟随系统", value: "system" },
];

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
        {/* 泳道 c T-c03 挂接点：模型偏好页签（默认/自定义四控件） */}
      </Space>
    </div>
  );
}
