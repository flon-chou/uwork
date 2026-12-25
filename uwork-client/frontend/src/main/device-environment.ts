/**
 * 设备时区探测（US-CLI-209；§7.14）。
 *
 * 零 electron 导入：主进程可测。Electron 的 Intl 是跨平台权威来源——
 * Python 侧在 Windows 上没有可靠的 IANA 探测，故由主进程推送。
 */
export function deviceTimezone(): string | null {
  const timezone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return typeof timezone === "string" && timezone !== "" ? timezone : null;
}
