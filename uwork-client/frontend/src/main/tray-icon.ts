/**
 * 托盘图标生成（§11.2/§11.18.1）：仓库无品牌位图资产，且不引入第三方依赖或下载式托盘主题，
 * 故用 Node 内置 zlib 就地编码一张 32×32 PNG——中性底色＋U 形字形。
 *
 * 纯函数（无 electron 导入）：便于定向测试与主进程复用。macOS 侧按模板图使用
 * （只用 alpha 通道，系统按菜单栏明暗着色）。
 */

import { deflateSync } from "node:zlib";

const CRC_TABLE: number[] = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table.push(c >>> 0);
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

export interface RgbaPixel {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** 编码 32×32 RGBA PNG（无过滤，zlib 压缩）。 */
export function encodePng(size: number, pixels: RgbaPixel[]): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  let offset = 0;
  for (let y = 0; y < size; y += 1) {
    raw[offset] = 0; // filter: none
    offset += 1;
    for (let x = 0; x < size; x += 1) {
      const pixel = pixels[y * size + x];
      raw[offset] = pixel.r;
      raw[offset + 1] = pixel.g;
      raw[offset + 2] = pixel.b;
      raw[offset + 3] = pixel.a;
      offset += 4;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** 圆角方底＋U 形字形；返回 RGBA 像素数组。 */
export function trayPixels(size = 32): RgbaPixel[] {
  const pixels: RgbaPixel[] = [];
  const radius = size * 0.22;
  const inset = size * 0.08;
  const base = { r: 0x2b, g: 0x2b, b: 0x2b, a: 255 };
  const glyph = { r: 0xff, g: 0xff, b: 0xff, a: 255 };
  const transparent = { r: 0, g: 0, b: 0, a: 0 };

  // U 形：两条竖笔＋底横
  const strokeLeft = Math.max(2, Math.round(size * 0.11));
  const strokeTop = Math.round(size * 0.24);
  const strokeBottom = Math.round(size * 0.7);
  const left = Math.round(size * 0.27);
  const right = Math.round(size * 0.73);
  const barTop = Math.round(size * 0.52);

  const inRoundedRect = (x: number, y: number, min: number, max: number): boolean => {
    if (x < min || y < min || x > max || y > max) return false;
    const cx = Math.min(Math.max(x, min + radius), max - radius);
    const cy = Math.min(Math.max(y, min + radius), max - radius);
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= radius * radius;
  };

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let pixel: RgbaPixel = transparent;
      if (inRoundedRect(x, y, inset, size - 1 - inset)) {
        const inLeftStroke = x >= left && x < left + strokeLeft && y >= strokeTop && y <= strokeBottom;
        const inRightStroke = x >= right - strokeLeft && x < right && y >= strokeTop && y <= strokeBottom;
        const inBar = x >= left && x < right && y >= barTop && y <= strokeBottom;
        pixel = inLeftStroke || inRightStroke || inBar ? glyph : base;
      }
      pixels.push(pixel);
    }
  }
  return pixels;
}

/** 生成托盘图标 PNG 字节。 */
export function trayIconPng(size = 32): Buffer {
  return encodePng(size, trayPixels(size));
}
