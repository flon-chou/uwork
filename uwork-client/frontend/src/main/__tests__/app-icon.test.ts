import { beforeEach, describe, expect, it, vi } from "vitest";

interface MockImage {
  reps: Array<{ scaleFactor: number; dataURL: string }>;
  template: boolean;
  addRepresentation(options: { scaleFactor?: number; dataURL?: string }): void;
  setTemplateImage(value: boolean): void;
}

const mocks = vi.hoisted(() => ({
  created: [] as MockImage[],
  setDockIcon: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { dock: { setIcon: mocks.setDockIcon } },
  nativeImage: {
    createFromDataURL: (dataURL: string): MockImage => {
      const image: MockImage = {
        reps: [{ scaleFactor: 1, dataURL }],
        template: false,
        addRepresentation(options) {
          image.reps.push({
            scaleFactor: options.scaleFactor ?? 1,
            dataURL: options.dataURL ?? "",
          });
        },
        setTemplateImage(value) {
          image.template = value;
        },
      };
      mocks.created.push(image);
      return image;
    },
  },
}));

import { appIconImage, installAppIcon, trayIconImage } from "../app-icon";

function pngHeaderOf(dataURL: string): string {
  const base64 = dataURL.replace(/^data:image\/png;base64,/, "");
  return Buffer.from(base64, "base64").subarray(0, 8).toString("hex");
}

describe("主进程品牌图标 NativeImage", () => {
  beforeEach(() => {
    mocks.created.length = 0;
    mocks.setDockIcon.mockClear();
  });

  it("托盘图标按平台输出 1x/2x 表示，macOS 标记为模板图", () => {
    const mac = trayIconImage("darwin") as unknown as MockImage;
    expect(mac.reps.map((rep) => rep.scaleFactor)).toEqual([1, 2]);
    expect(mac.reps.every((rep) => pngHeaderOf(rep.dataURL) === "89504e470d0a1a0a")).toBe(true);
    expect(mac.template).toBe(true);

    const win = trayIconImage("win32") as unknown as MockImage;
    expect(win.reps.map((rep) => rep.scaleFactor)).toEqual([1, 2]);
    expect(win.template).toBe(false);
  });

  it("应用图标 1x/2x 缓存复用，macOS 就绪后写 Dock 图标", () => {
    const first = appIconImage() as unknown as MockImage;
    const second = appIconImage() as unknown as MockImage;
    expect(second).toBe(first);
    expect(first.reps.map((rep) => rep.scaleFactor)).toEqual([1, 2]);
    expect(first.template).toBe(false);

    installAppIcon("darwin");
    expect(mocks.setDockIcon).toHaveBeenCalledTimes(1);
    expect(mocks.setDockIcon).toHaveBeenCalledWith(first);
  });

  it("非 macOS 不写 Dock 图标", () => {
    installAppIcon("win32");
    installAppIcon("linux");
    expect(mocks.setDockIcon).not.toHaveBeenCalled();
  });
});
