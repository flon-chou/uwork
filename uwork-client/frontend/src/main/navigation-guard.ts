/** 主窗导航/开窗守卫纯逻辑（修复域 D1，fix-d1-2026-12；零 electron 导入，装配见 main/index.ts）。

- 缺陷：主窗 BrowserWindow 此前只配 preload，无 setWindowOpenHandler / will-navigate 守卫
  （预览窗在 attachments.ts openHtmlPreviewWindow 已有两者）——任何 `target=_blank` 开新窗、
  拖入文件整窗导航都会继承 preload 全桥（window.uwork 等）。
- 白名单口径：
  - dev（http(s) origin）：同 origin 任意路径放行（AppErrorBoundary 的 `location.assign("/chat")`
    在 dev 解析为同源路径，须放行）；
  - prod（file: 入口）：仅入口文件 URL 本身（同 host+path；query/hash 只是同一文件的参数面，
    应用自身经 loadFile query 传明度种子）；
  - 其它协议（javascript:、about:、data:、外源 http、其他 file 路径）一律拒绝。
- 类型用最小结构面描述 Electron WebContents 相关成员，模块保持可测且不触碰 electron。
*/

/** Electron WebContents 中守卫需要的最小结构面（不含 electron 导入）。 */
export interface GuardedWebContents {
  setWindowOpenHandler(handler: () => { action: "deny" }): void;
  on(
    event: "will-navigate" | "will-redirect",
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): void;
}

/** url 是否为应用自身可放行的导航目标（appUrl＝窗口加载的应用入口 URL）。 */
export function isAppNavigationUrl(url: string, appUrl: string): boolean {
  let parsed: URL;
  let app: URL;
  try {
    parsed = new URL(url);
    app = new URL(appUrl);
  } catch {
    return false; // 解析失败按拒绝处理
  }
  if (app.protocol === "file:") {
    // prod：仅入口文件本身（host+path 相同；query/hash 不改变所加载文件）
    return parsed.protocol === "file:" && parsed.host === app.host && parsed.pathname === app.pathname;
  }
  if (app.protocol !== "http:" && app.protocol !== "https:") return false;
  // dev：同 http(s) origin 任意路径放行；javascript:/about:/data:/外源均不同 origin，落拒
  return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin === app.origin;
}

/** 装配主窗守卫：window.open 一律 deny；will-navigate/will-redirect 拒绝非应用 URL。 */
export function installMainWindowGuards(webContents: GuardedWebContents, appUrl: string): void {
  // 新窗一律拒绝：主窗不开新窗，外链统一经 chat:openExternal 白名单（Task 9 形制）
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const rejectForeign = (event: { preventDefault(): void }, url: string): void => {
    if (!isAppNavigationUrl(url, appUrl)) event.preventDefault();
  };
  webContents.on("will-navigate", rejectForeign);
  webContents.on("will-redirect", rejectForeign);
}
