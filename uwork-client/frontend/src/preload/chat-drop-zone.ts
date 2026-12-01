/** 文档级文件拖放/粘贴拦截纯逻辑（修复域 D1，fix-d1-2026-12；零 electron 导入，
 * Electron 注入面经 deps 在 preload/index.ts 提供）。

- 缺陷：旧 drop 处理器只在限定区内 preventDefault——Chromium 对拖入窗口的文件默认行为＝
  整窗导航到该文件的 file:// URL，preload 随之重注入，window.uwork 全桥暴露给被拖入
  HTML 的脚本。
- 本模块口径：dragover/drop 只要 dataTransfer.types 含 "Files" 就一律 preventDefault
  （杜绝导航，无论落点）；附件路径解析与注册仍只发生在限定区内；限定区外 preventDefault
  后什么都不做；非文件拖拽区外不拦截；paste 保持只在限定区内处理（文本粘贴不拦截）。
- 测试位置：src/main/__tests__/chat-drop-zone.test.ts（vitest include 圈定，见 vitest.config.ts）。
*/

export interface DropPasteDeps {
  /** target 是否落在附件限定区（dropzone/composer）。 */
  isInZone(target: EventTarget | null): boolean;
  /** 把附件路径交给主进程（preload 侧注入 ipcRenderer.invoke）。 */
  registerPaths(paths: string[]): void;
  /** File→磁盘路径；无磁盘路径（空 File）返回 null 拒绝。 */
  resolvePath(file: File): string | null;
}

export interface DropPasteHandlers {
  dragover(event: DragEvent): void;
  drop(event: DragEvent): void;
  paste(event: ClipboardEvent): void;
}

function isFileDrag(event: DragEvent): boolean {
  // Chromium 对文件拖拽恒置 types:["Files"]，守卫按此判据（判定文件拖拽的唯一依据）；
  // 限定区内附件登记沿用 Task 9 口径按 files 有无处理，二者解耦（见 drop 注释）。
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

function pathsFromEventFiles(deps: DropPasteDeps, files: ArrayLike<File>): string[] {
  const paths: string[] = [];
  for (const file of Array.from(files)) {
    const resolved = deps.resolvePath(file);
    if (typeof resolved === "string" && resolved.length > 0) paths.push(resolved);
  }
  return paths;
}

/** 构造文档级 dragover/drop/paste 监听器（preload 装载一次；测试直接调用）。 */
export function createDropPasteHandlers(deps: DropPasteDeps): DropPasteHandlers {
  return {
    // 文件拖拽一律 preventDefault（放行 drop 事件触发、阻断默认导航链路）；
    // 非文件拖拽保持旧口径：仅限定区内放行 drop，区外不动
    dragover(event) {
      if (isFileDrag(event) || deps.isInZone(event.target)) event.preventDefault();
    },
    drop(event) {
      if (deps.isInZone(event.target)) {
        // 限定区内（Task 9 口径保持）：一律 preventDefault 并按 files 登记附件
        event.preventDefault();
        const paths = pathsFromEventFiles(deps, event.dataTransfer?.files ?? []);
        if (paths.length === 0) return;
        deps.registerPaths(paths);
        return;
      }
      // 限定区外（修复域 D1）：文件拖拽（types 含 Files）一律 preventDefault，杜绝
      // 「拖入即整窗导航」；preventDefault 后什么都不做（不解析、不注册）。其余拖拽
      // 区外不动（页面默认行为保持，见 attachments.test.ts 区外契约）。
      if (isFileDrag(event)) event.preventDefault();
    },
    // 粘贴保持只在限定区内处理：文本粘贴（含区外）不拦截
    paste(event) {
      if (!deps.isInZone(event.target)) return;
      const files = event.clipboardData?.files;
      if (!files || files.length === 0) return; // 文本粘贴不拦截
      event.preventDefault();
      const paths = pathsFromEventFiles(deps, files);
      if (paths.length === 0) return;
      deps.registerPaths(paths);
    },
  };
}
