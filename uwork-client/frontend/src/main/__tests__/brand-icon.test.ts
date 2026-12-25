import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { brandGlyphPng, brandTilePng, trayIconPng } from "../brand-icon";

interface DecodedPng {
  width: number;
  height: number;
  pixel(x: number, y: number): [number, number, number, number];
}

function decodePng(png: Buffer): DecodedPng {
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  let offset = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("ascii");
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      expect(data[8]).toBe(8);
      expect(data[9]).toBe(6);
    }
    if (type === "IDAT") idat.push(data);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  expect(raw.length).toBe((width * 4 + 1) * height);
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    expect(raw[row]).toBe(0);
    raw.copy(rgba, y * width * 4, row + 1, row + 1 + width * 4);
  }
  return {
    width,
    height,
    pixel: (x, y) => {
      const index = (y * width + x) * 4;
      return [rgba[index], rgba[index + 1], rgba[index + 2], rgba[index + 3]];
    },
  };
}

describe("品牌标识图标栅格化", () => {
  it("brandGlyphPng 按 BrandMark 几何绘制深空蓝 U 与电光青菱形", () => {
    const png = decodePng(brandGlyphPng(64));
    expect([png.width, png.height]).toEqual([64, 64]);
    expect(png.pixel(0, 0)[3]).toBe(0);
    // viewBox(50,80) → 像素(13,21) 落在 U 左竖笔内
    expect(png.pixel(13, 21)).toEqual([0x17, 0x3a, 0x6b, 255]);
    // viewBox(120,102) → 像素(32,27) 落在菱形核心内
    expect(png.pixel(32, 27)).toEqual([0x22, 0xd3, 0xee, 255]);
    // 两臂之间上方无图形
    expect(png.pixel(32, 10)[3]).toBe(0);
  });

  it("brandGlyphPng ≤12px 隐去菱形，16px 保留（同 BrandMark 收口）", () => {
    expect(decodePng(brandGlyphPng(12)).pixel(6, 5)[3]).toBe(0);
    expect(decodePng(brandGlyphPng(16)).pixel(7, 6)).toEqual([0x22, 0xd3, 0xee, 255]);
  });

  it("brandTilePng 墨黑圆角方底上绘制白色 U 与电光青菱形", () => {
    const png = decodePng(brandTilePng(64));
    expect([png.width, png.height]).toEqual([64, 64]);
    expect(png.pixel(0, 0)[3]).toBe(0);
    expect(png.pixel(8, 32)).toEqual([0x1a, 0x1f, 0x2b, 255]);
    expect(png.pixel(16, 23)).toEqual([0xff, 0xff, 0xff, 255]);
    expect(png.pixel(32, 28)).toEqual([0x22, 0xd3, 0xee, 255]);
  });

  it("trayIconPng：macOS 用单色模板剪影，Windows/Linux 用品牌方砖", () => {
    const mac = decodePng(trayIconPng(32, "darwin"));
    expect([mac.width, mac.height]).toEqual([32, 32]);
    expect(mac.pixel(0, 0)[3]).toBe(0);
    expect(mac.pixel(6, 10)).toEqual([0, 0, 0, 255]);
    expect(mac.pixel(16, 14)).toEqual([0, 0, 0, 255]);

    const win = decodePng(trayIconPng(32, "win32"));
    expect(win.pixel(0, 0)[3]).toBe(0);
    expect(win.pixel(4, 16)).toEqual([0x1a, 0x1f, 0x2b, 255]);
    expect(win.pixel(16, 14)).toEqual([0x22, 0xd3, 0xee, 255]);
  });
});
