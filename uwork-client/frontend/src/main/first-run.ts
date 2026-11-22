/**
 * 首启与旧根检测（T-d09；§1.7 首次启动行）：数据根目录确保（幂等、首启不报错）；
 * 旧根（~/.workdeck）只读检测——存在可迁能力形制（skills/connectors/plugins 目录或
 * SKILL.md）才触发迁移引导位（MigrationWizard 由泳道 b 承载，此处只提供检测与 IPC）。
 * 纯 node 逻辑（零 electron 导入，dataRoot/legacyRoot 参数注入可测）。
 */

import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/** 首启确保数据根存在（幂等；账号层登录后按 account_id 创建，不预建）。 */
export function ensureDataRoot(dataRoot: string): void {
  mkdirSync(dataRoot, { recursive: true });
}

/** 旧根能力形制目录/文件名（§1.8 取证清单）。 */
const LEGACY_CAPABILITY_MARKERS = ["skills", "connectors", "plugins", "SKILL.md"];

/** 旧根检测（只读）：根存在且有可迁能力形制 → 触发迁移引导。 */
export function legacyRootHint(legacyRoot: string): boolean {
  if (!existsSync(legacyRoot)) return false;
  try {
    const stats = statSync(legacyRoot);
    if (!stats.isDirectory()) return false;
    const entries = new Set(readdirSync(legacyRoot));
    return LEGACY_CAPABILITY_MARKERS.some((marker) => entries.has(marker));
  } catch {
    // 检测失败按无引导处理（不阻塞启动）
    return false;
  }
}

/** 默认旧根路径（~/.workdeck；调用方注入主进程 homedir）。 */
export function defaultLegacyRoot(homedir: string): string {
  return path.join(homedir, ".workdeck");
}
