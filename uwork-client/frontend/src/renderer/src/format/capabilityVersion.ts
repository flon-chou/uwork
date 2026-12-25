// 能力版本比较（2026-12-25 版式整改轮）：更新检测＝本机已装版本落后市场最新版本。
// SemVer 主版本比较（x.y.z 前缀数字）；非标准版本串按「不等即落后」处理（保守提示，不静默吞掉）。

/** 解析 SemVer 主版本号；非标准版本串返回 null。 */
function parseCore(version: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** 市场最新版本是否新于本机已装版本。 */
export function isUpdateAvailable(
  installedVersion: string | undefined,
  latestVersion: string | undefined,
): boolean {
  if (installedVersion === undefined || latestVersion === undefined) return false;
  if (installedVersion === latestVersion) return false;
  const installed = parseCore(installedVersion);
  const latest = parseCore(latestVersion);
  if (installed === null || latest === null) return true;
  for (let index = 0; index < 3; index += 1) {
    if (latest[index] !== installed[index]) return latest[index] > installed[index];
  }
  return false;
}