/**
 * 首启数据根确保（§1.7 首次启动行）：目录创建幂等、首启不报错。
 * 纯 node 逻辑（零 electron 导入，dataRoot 参数注入可测）。
 *
 * 旧能力导入已整链退役（US-CLI-48）：此文件不再探测旧产品目录，不读取旧安装记录，
 * 也不向渲染层暴露任何迁移检测位。首启只保证本产品数据根存在。
 */

import { mkdirSync } from "node:fs";

/** 首启确保数据根存在（幂等；账号层登录后按 account_id 创建，不预建）。 */
export function ensureDataRoot(dataRoot: string): void {
  mkdirSync(dataRoot, { recursive: true });
}
