// 四类能力默认图标（2026-12-04 D3）：用户提供的四个 SVG 原样内置（插件/技能/MCP/OpenAPI），
// 与管理端同类型同图形、不经上传校验链路；SVG 以静态资产文件保存、<img> 渲染，不重写路径。
// 前景适配（2026-12-04 F1）：浅色保持原 SVG 颜色；暗色把同一资产作 CSS 遮罩，前景继承容器
// 既有图标前景 token（currentColor），图形路径不变。
// 判定口径：source_type=openapi → OpenAPI 图标，其余连接器 → MCP 图标。

import mcpIcon from "../theme/assets/capability-icons/mcp.svg?url";
import openapiIcon from "../theme/assets/capability-icons/openapi.svg?url";
import pluginIcon from "../theme/assets/capability-icons/plugin.svg?url";
import skillIcon from "../theme/assets/capability-icons/skill.svg?url";

export type CapabilityDisplayType = "plugin" | "skill" | "mcp" | "openapi";

export function capabilityDisplayType(
  kind: string,
  sourceType?: string | null,
): CapabilityDisplayType {
  if (kind === "plugin") return "plugin";
  if (kind === "skill") return "skill";
  return sourceType === "openapi" ? "openapi" : "mcp";
}

const ICON_SRC: Record<CapabilityDisplayType, string> = {
  plugin: pluginIcon,
  skill: skillIcon,
  mcp: mcpIcon,
  openapi: openapiIcon,
};

export function CapabilityDefaultIcon({
  type,
  size = 24,
}: {
  type: CapabilityDisplayType;
  size?: number;
}) {
  return (
    <span
      className="uw-cap-default-icon"
      /* style-dynamic：图标尺寸随调用方传入，明暗两态共用同一尺寸 */
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <img
        className="uw-cap-default-icon-light"
        src={ICON_SRC[type]}
        width={size}
        height={size}
        data-capability-icon={type}
        alt=""
        aria-hidden="true"
        draggable={false}
      />
      <span
        className={`uw-cap-default-icon-dark uw-cap-icon-${type}`}
        data-capability-icon={type}
        aria-hidden="true"
      />
    </span>
  );
}