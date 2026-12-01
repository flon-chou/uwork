// 修复域 D1 红测（fix-d1-2026-12）：文档级文件拖放拦截纯逻辑。
// 缺陷：preload 旧 drop 处理器只在限定区内 preventDefault——限定区外拖入文件走 Chromium
// 默认行为＝整窗导航到该文件 file:// URL，preload 重注入后 window.uwork 全桥暴露给
// 被拖入 HTML 的脚本。本测试钉纯逻辑模块（零 electron 导入），Electron 注入面在
// preload/index.ts 经 deps 提供。vitest include 只收 renderer 与 main/__tests__，
// 故本文件放 src/main/__tests__/（与模块分离是有意的，见 vitest.config.ts 注释）。

import { afterEach, describe, expect, it, vi } from "vitest";
import { createDropPasteHandlers } from "../../preload/chat-drop-zone";

const ZONE_SELECTOR = "[data-chat-dropzone],[data-chat-composer]";

/** 与 preload 同口径的限定区判定（真实 closest 逻辑，不用桩）。 */
function isInZone(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ZONE_SELECTOR) !== null;
}

/** 构造带载荷属性的事件（拖放=dataTransfer、粘贴=clipboardData）；preventDefault 用 spy 观测。 */
function makeEvent(type: string, payload?: unknown, target?: Element | null, payloadKey = "dataTransfer") {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const preventDefault = vi.spyOn(event, "preventDefault");
  if (payload !== undefined) {
    Object.defineProperty(event, payloadKey, { value: payload });
  }
  if (target !== undefined) {
    Object.defineProperty(event, "target", { value: target });
  }
  return { event, preventDefault };
}

function fileDragTransfer(files: ArrayLike<File>) {
  return { types: ["Files"], files };
}

function textDragTransfer() {
  return { types: ["text/plain"], files: [] };
}

function makeDeps(resolved: string | null = "/tmp/a.txt") {
  return {
    isInZone,
    registerPaths: vi.fn<(paths: string[]) => void>(),
    resolvePath: vi.fn<(file: File) => string | null>(() => resolved),
  };
}

function setupZone(): { inside: Element; outside: Element } {
  const zone = document.createElement("div");
  zone.setAttribute("data-chat-dropzone", "");
  const inside = document.createElement("span");
  zone.appendChild(inside);
  document.body.appendChild(zone);
  const outside = document.createElement("span");
  document.body.appendChild(outside);
  return { inside, outside };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("createDropPasteHandlers（D1 文档级文件拖放拦截）", () => {
  it("限定区外 drop 文件：preventDefault（杜绝整窗导航）且 registerPaths 不调用", () => {
    const { outside } = setupZone();
    const deps = makeDeps();
    const handlers = createDropPasteHandlers(deps);
    const { event, preventDefault } = makeEvent("drop", fileDragTransfer([{ name: "a.txt" } as File]), outside);
    handlers.drop(event as DragEvent);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(deps.registerPaths).not.toHaveBeenCalled();
  });

  it("限定区内 drop 文件：preventDefault 且 registerPaths 收到解析路径", () => {
    const { inside } = setupZone();
    const deps = makeDeps();
    const handlers = createDropPasteHandlers(deps);
    const { event, preventDefault } = makeEvent("drop", fileDragTransfer([{ name: "a.txt" } as File]), inside);
    handlers.drop(event as DragEvent);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(deps.registerPaths).toHaveBeenCalledWith(["/tmp/a.txt"]);
  });

  it("限定区内 drop 但全部文件无磁盘路径：不 registerPaths", () => {
    const { inside } = setupZone();
    const deps = makeDeps(null);
    const handlers = createDropPasteHandlers(deps);
    const { event, preventDefault } = makeEvent("drop", fileDragTransfer([{ name: "x" } as File]), inside);
    handlers.drop(event as DragEvent);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(deps.registerPaths).not.toHaveBeenCalled();
  });

  it("非文件拖拽（types 不含 Files）区外 dragover：不 preventDefault", () => {
    const { outside } = setupZone();
    const deps = makeDeps();
    const handlers = createDropPasteHandlers(deps);
    const { event, preventDefault } = makeEvent("dragover", textDragTransfer(), outside);
    handlers.dragover(event as DragEvent);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(deps.registerPaths).not.toHaveBeenCalled();
  });

  it("文件拖拽区外 dragover：preventDefault（阻断 drop 前的默认链路）", () => {
    const { outside } = setupZone();
    const deps = makeDeps();
    const handlers = createDropPasteHandlers(deps);
    const { event, preventDefault } = makeEvent("dragover", fileDragTransfer([{ name: "a.txt" } as File]), outside);
    handlers.dragover(event as DragEvent);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it("区外文本粘贴：不 preventDefault 不 registerPaths", () => {
    const { outside } = setupZone();
    const deps = makeDeps();
    const handlers = createDropPasteHandlers(deps);
    const { event, preventDefault } = makeEvent(
      "paste",
      { types: ["text/plain"], files: [] },
      outside,
      "clipboardData",
    );
    handlers.paste(event as ClipboardEvent);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(deps.registerPaths).not.toHaveBeenCalled();
  });

  it("区内文件粘贴：preventDefault 且 registerPaths 收到路径（既有能力保持）", () => {
    const { inside } = setupZone();
    const deps = makeDeps();
    const handlers = createDropPasteHandlers(deps);
    const { event, preventDefault } = makeEvent(
      "paste",
      { types: ["Files"], files: [{ name: "a.txt" } as File] },
      inside,
      "clipboardData",
    );
    handlers.paste(event as ClipboardEvent);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(deps.registerPaths).toHaveBeenCalledWith(["/tmp/a.txt"]);
  });

  it("区内文本粘贴：不 preventDefault（文本粘贴不拦截）", () => {
    const { inside } = setupZone();
    const deps = makeDeps();
    const handlers = createDropPasteHandlers(deps);
    const { event, preventDefault } = makeEvent(
      "paste",
      { types: ["text/plain"], files: [] },
      inside,
      "clipboardData",
    );
    handlers.paste(event as ClipboardEvent);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(deps.registerPaths).not.toHaveBeenCalled();
  });
});
