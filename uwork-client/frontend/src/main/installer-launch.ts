/**
 * 已验签安装器拉起（阶段 5 M-2 真接安装链；§11.3 安装形态 2026-11-23 裁定）：
 * 用户确认后退出进程并 detached 拉起已验签安装包——平台分派：darwin 经 `open`
 * （安装器为 dmg/pkg 由系统安装面接管）、win32/linux 直接执行安装器。
 * 本文件零 electron 导入（child_process 即可）， detached＋unref 保证父进程退出
 * 后安装器继续运行；§1.7 数据根账号层不触碰（安装器只收到包路径参数）。
 */

import { spawn } from "node:child_process";

export interface InstallerPlan {
  command: string;
  args: string[];
}

/** 平台分派计划（纯函数可测）：darwin＝open；win32/linux＝直接执行。 */
export function planInstallerLaunch(platform: NodeJS.Platform, file: string): InstallerPlan {
  if (platform === "darwin") return { command: "open", args: [file] };
  return { command: file, args: [] };
}

/**
 * 拉起安装器（fire-and-forget：调用方随后退出应用）。
 * 拉起失败（如目标不可执行）返回 ok=false 与原因——不退出应用、不装。
 */
export function launchInstaller(
  platform: NodeJS.Platform,
  file: string,
): { ok: boolean; reason?: string } {
  const plan = planInstallerLaunch(platform, file);
  try {
    const child = spawn(plan.command, plan.args, { detached: true, stdio: "ignore" });
    // detached 拉起后父子脱钩；异步错误（如 ENOENT）仅吞不计——同步路径已由返回值表达
    child.on("error", () => {});
    child.unref();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: `安装器拉起失败: ${String(err)}` };
  }
}
