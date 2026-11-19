// Vitest jsdom 环境：antd 组件渲染所需的全局 API 桩（jsdom 未实现 matchMedia/ResizeObserver）。

import '@testing-library/jest-dom/vitest';
import {cleanup} from '@testing-library/react';
import {afterEach} from 'vitest';

afterEach(async () => {
  // 先排空 React 调度器待办（两次宏任务），避免环境拆除后 setImmediate 触达已销毁的 window
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
  cleanup();
  // antd message/notification 渲染在组件树外的 body 门户，cleanup 不会移除——经官方 API 销毁防跨用例串扰
  void import('antd').then(({message, notification}) => {
    message.destroy();
    notification.destroy();
  });
});

// react-dom 调度器残留：文件级 jsdom 环境拆除后仍可能有 setImmediate 回调触达已销毁的 window
// ——包装 setImmediate 丢弃环境已拆的残留回调（测试全绿下的拆除期误报）
const rawSetImmediate = globalThis.setImmediate?.bind(globalThis);
if (rawSetImmediate) {
  (globalThis as unknown as {setImmediate: unknown}).setImmediate = (
    callback: (...args: unknown[]) => void,
    ...args: unknown[]
  ) =>
    rawSetImmediate(() => {
      if (typeof (globalThis as {window?: unknown}).window === 'undefined') {
        return;
      }
      callback(...args);
    });
}

// Node ≥25 自带惰性 localStorage 占位对象（无方法），vitest 合并全局时会盖过 jsdom 的实现
// —— 这里装回内存版 Storage，保证 window.localStorage 与 http 封装读同一实例。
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
    this.map.set(key, String(value));
  }
}

Object.defineProperty(window, 'localStorage', {configurable: true, value: new MemoryStorage()});

if (typeof window !== 'undefined') {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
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
    Object.defineProperty(window, 'ResizeObserver', {writable: true, value: ResizeObserverStub});
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
}
