// Vitest jsdom 环境：antd 组件渲染所需的全局 API 桩（jsdom 未实现 matchMedia/ResizeObserver）。

import "@testing-library/jest-dom/vitest";
import { act, cleanup } from "@testing-library/react";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach } from "vitest";

// 主进程日志按 UWORK_DATA_ROOT 落盘：测试统一指向临时数据根，避免触碰真实 ~/.uwork-dev。
if (!process.env.UWORK_DATA_ROOT) {
  const testRoot = mkdtempSync(path.join(tmpdir(), "uwork-vitest-data-"));
  process.env.UWORK_DATA_ROOT = testRoot;
  process.once("exit", () => rmSync(testRoot, { recursive: true, force: true }));
}

afterEach(async () => {
  cleanup();
  // antd message/notification 渲染在组件树外的 body 门户，cleanup 不会移除——经官方 API 销毁防跨用例串扰
  await act(async () => {
    await import("antd").then(({ message, notification }) => {
      message.destroy();
      notification.destroy();
    });
    // 等待组件/门户/任务真实结束：销毁等卸载动作自身会再排 React 调度任务，
    // 故排空放在最后——同原语（setImmediate）链式多轮，直至待办真实触达完成（不吞回调）
    for (let round = 0; round < 24; round += 1) {
      await new Promise<void>((resolve) => setImmediate(() => resolve()));
    }
  });
});

// Node ≥25 自带惰性 localStorage 占位对象（无方法），vitest 合并全局时会盖过 jsdom 的实现
// —— 这里装回内存版 Storage，保证 window.localStorage 与渲染层代码读同一实例。
class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();

  get length() {
    return this.map.size;
  }

  clear() {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string) {
    this.map.delete(key);
  }

  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

Object.defineProperty(window, "localStorage", { configurable: true, value: new MemoryStorage() });

if (typeof window !== "undefined") {
  if (!window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
  if (!window.ResizeObserver) {
    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.defineProperty(window, "ResizeObserver", { writable: true, value: ResizeObserverStub });
  }
  // AntD X 消息流滚动兼容钩子依赖 IntersectionObserver（jsdom 未实现——T-a07 增补）
  if (!window.IntersectionObserver) {
    class IntersectionObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
      root: Element | null = null;
      rootMargin: string = "";
      thresholds: readonly number[] = [];
    }
    Object.defineProperty(window, "IntersectionObserver", {
      writable: true,
      value: IntersectionObserverStub,
    });
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
  // jsdom 未实现 Element.scrollTo（AntD X Bubble.List scrollTo 平滑滚底调用面）
  if (!Element.prototype.scrollTo) {
    Element.prototype.scrollTo = () => {};
  }
}
