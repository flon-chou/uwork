// T-d09（US-CLI-49 断网提示与离线边界）：离线横幅与状态管理——断网明确提示需联网校验
// （积分/专家定义）、本地已装能力可见可管理、账号级启停断网暂存标注未同步（§3.11.1）。
// 横幅常挂 App 路由层；onlineStore 经 navigator.onLine＋online/offline 事件驱动。

import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OfflineBanner } from "../OfflineBanner";
import { onlineStore } from "../../onlineStore";

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value: online,
  });
  act(() => {
    window.dispatchEvent(new window.Event(online ? "online" : "offline"));
  });
}

afterEach(() => {
  setOnline(true);
  vi.unstubAllGlobals();
});

describe("离线横幅与状态管理（T-d09）", () => {
  it("断网显示横幅：需联网校验（积分/专家定义）＋本地能力可见可管理＋启停暂存标注未同步", () => {
    setOnline(false);
    expect(onlineStore.get()).toBe(false);
    render(<OfflineBanner />);
    const banner = screen.getByTestId("offline-banner");
    expect(banner).toHaveTextContent(/离线/);
    expect(banner).toHaveTextContent(/联网/);
    expect(banner).toHaveTextContent(/积分余额与专家定义需联网校验/);
    expect(banner).toHaveTextContent(/本地已安装的能力仍可查看与管理/);
    expect(banner).toHaveTextContent(/未同步/);
  });

  it("恢复联网横幅消失", () => {
    setOnline(false);
    render(<OfflineBanner />);
    expect(screen.getByTestId("offline-banner")).toBeInTheDocument();
    setOnline(true);
    expect(onlineStore.get()).toBe(true);
    expect(screen.queryByTestId("offline-banner")).not.toBeInTheDocument();
  });

  it("在线时不渲染横幅", () => {
    setOnline(true);
    render(<OfflineBanner />);
    expect(screen.queryByTestId("offline-banner")).not.toBeInTheDocument();
  });
});
