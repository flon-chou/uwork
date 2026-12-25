/**
 * 品牌标识图标栅格化（主进程图标唯一来源）：几何与渲染层 BrandMark 一致
 * （U 形主体＋菱形核心，240 视框）。纯 Node 实现 PNG 编码，不引入位图资产或第三方依赖。
 */

import { deflateSync } from "node:zlib";

export type Rgb = readonly [number, number, number];

export const BRAND_MARK_LIGHT: Rgb = [0x17, 0x3a, 0x6b];
export const BRAND_MARK_WHITE: Rgb = [0xff, 0xff, 0xff];
export const BRAND_CORE: Rgb = [0x22, 0xd3, 0xee];
export const BRAND_INK: Rgb = [0x1a, 0x1f, 0x2b];

const VIEW_SIZE = 240;
const CUBIC_STEPS = 24;
const TILE_INSET_RATIO = 0.09;
const TILE_RADIUS_RATIO = 0.2237;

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

/** 编码 RGBA（straight alpha）PNG：每行 filter=0。 */
export function encodePng(size: number, rgba: Uint8Array): Buffer {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const out = y * (stride + 1);
    raw[out] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), out + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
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

type Point = readonly [number, number];

interface GlyphTransform {
  origin: number;
  scale: number;
}

export interface BrandGlyphOptions {
  mark?: Rgb;
  core?: Rgb;
  /** 模板单色：U 与菱形同用 mark 色，rgb 不参与着色（macOS 只取 alpha） */
  monochrome?: boolean;
}

function appendCubic(
  points: Point[],
  p0: Point,
  p1: Point,
  p2: Point,
  p3: Point,
): void {
  for (let step = 1; step <= CUBIC_STEPS; step += 1) {
    const t = step / CUBIC_STEPS;
    const u = 1 - t;
    const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
    const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
    points.push([x, y]);
  }
}

/** 与 BrandMark 的 U 路径 `M50 46V132C50 169 77 196 114 196H126C163 196 190 169 190 132V46` 同源。 */
function uPathPoints(): Point[] {
  const points: Point[] = [[50, 46], [50, 132]];
  appendCubic(points, [50, 132], [50, 169], [77, 196], [114, 196]);
  points.push([126, 196]);
  appendCubic(points, [126, 196], [163, 196], [190, 169], [190, 132]);
  points.push([190, 46]);
  return points;
}

function composite(rgba: Uint8Array, index: number, color: Rgb, coverage: number): void {
  if (coverage <= 0) return;
  const dstAlpha = rgba[index + 3] / 255;
  const outAlpha = coverage + dstAlpha * (1 - coverage);
  if (outAlpha <= 0) return;
  const keep = dstAlpha * (1 - coverage);
  rgba[index] = Math.round((color[0] * coverage + rgba[index] * keep) / outAlpha);
  rgba[index + 1] = Math.round((color[1] * coverage + rgba[index + 1] * keep) / outAlpha);
  rgba[index + 2] = Math.round((color[2] * coverage + rgba[index + 2] * keep) / outAlpha);
  rgba[index + 3] = Math.round(outAlpha * 255);
}

function strokeCoverage(
  size: number,
  points: Point[],
  radius: number,
  coverage: Float32Array,
): void {
  const pad = radius + 1;
  for (let i = 1; i < points.length; i += 1) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSq = dx * dx + dy * dy;
    const minX = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(ax, bx) + pad));
    const minY = Math.max(0, Math.floor(Math.min(ay, by) - pad));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(ay, by) + pad));
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const px = x + 0.5;
        const py = y + 0.5;
        const rawT = lengthSq === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / lengthSq;
        const t = Math.min(1, Math.max(0, rawT));
        const dist = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
        const c = Math.min(1, Math.max(0, radius + 0.5 - dist));
        const index = y * size + x;
        if (c > coverage[index]) coverage[index] = c;
      }
    }
  }
}

function drawGlyph(
  rgba: Uint8Array,
  size: number,
  transform: GlyphTransform,
  options: BrandGlyphOptions,
): void {
  const renderedSize = transform.scale * VIEW_SIZE;
  // 与 BrandMark 同口径：≤12px 隐去菱形防糊，≤32px 加粗笔画
  const showCore = renderedSize > 12;
  const strokeWidth = renderedSize <= 32 ? 40 : 34;
  const mark = options.mark ?? BRAND_MARK_LIGHT;
  const core = options.monochrome === true ? mark : (options.core ?? BRAND_CORE);

  const points = uPathPoints().map(([x, y]): Point => [
    transform.origin + x * transform.scale,
    transform.origin + y * transform.scale,
  ]);
  const coverage = new Float32Array(size * size);
  strokeCoverage(size, points, (strokeWidth / 2) * transform.scale, coverage);
  for (let index = 0; index < coverage.length; index += 1) {
    if (coverage[index] > 0) composite(rgba, index * 4, mark, coverage[index]);
  }
  if (!showCore) return;

  const centerX = transform.origin + 120 * transform.scale;
  const centerY = transform.origin + 102 * transform.scale;
  const radius = 26 * transform.scale;
  const minX = Math.max(0, Math.floor(centerX - radius - 1));
  const maxX = Math.min(size - 1, Math.ceil(centerX + radius + 1));
  const minY = Math.max(0, Math.floor(centerY - radius - 1));
  const maxY = Math.min(size - 1, Math.ceil(centerY + radius + 1));
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const l1 = Math.abs(x + 0.5 - centerX) + Math.abs(y + 0.5 - centerY);
      const c = Math.min(1, Math.max(0, 0.5 - (l1 - radius) / Math.SQRT2));
      if (c > 0) composite(rgba, (y * size + x) * 4, core, c);
    }
  }
}

function drawTile(rgba: Uint8Array, size: number): void {
  const inset = size * TILE_INSET_RATIO;
  const side = size - inset * 2;
  const radius = side * TILE_RADIUS_RATIO;
  const half = side / 2;
  const center = size / 2;
  const min = Math.max(0, Math.floor(inset - 1));
  const max = Math.min(size - 1, Math.ceil(size - inset + 1));
  for (let y = min; y <= max; y += 1) {
    for (let x = min; x <= max; x += 1) {
      const qx = Math.abs(x + 0.5 - center) - (half - radius);
      const qy = Math.abs(y + 0.5 - center) - (half - radius);
      const dist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
      const c = Math.min(1, Math.max(0, 0.5 - dist));
      if (c > 0) composite(rgba, (y * size + x) * 4, BRAND_INK, c);
    }
  }
}

/** 透明底品牌标识（默认浅底彩色版：深空蓝 U＋电光青菱形）。 */
export function brandGlyphPng(size: number, options: BrandGlyphOptions = {}): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  drawGlyph(rgba, size, { origin: 0, scale: size / VIEW_SIZE }, options);
  return encodePng(size, rgba);
}

/** 应用图标：墨黑圆角方底＋白色 U＋电光青菱形（品牌「深底 U 反白、菱形留青」口径）。 */
export function brandTilePng(size: number): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  drawTile(rgba, size);
  const inset = size * TILE_INSET_RATIO;
  const side = size - inset * 2;
  drawGlyph(
    rgba,
    size,
    { origin: inset, scale: side / VIEW_SIZE },
    { mark: BRAND_MARK_WHITE, core: BRAND_CORE },
  );
  return encodePng(size, rgba);
}

/** 托盘图标：macOS 用单色模板剪影（系统按菜单栏明暗着色）；其余平台用品牌方砖。 */
export function trayIconPng(size: number, platform: NodeJS.Platform = process.platform): Buffer {
  if (platform === "darwin") {
    return brandGlyphPng(size, { mark: [0, 0, 0], monochrome: true });
  }
  return brandTilePng(size);
}
