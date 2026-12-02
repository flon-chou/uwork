// T16/C10：首帧窗口契约——show:false ＋ ready-to-show 显示；冷启动计时移入首帧可显示点。
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");

describe("主窗口首帧（T16/C10）", () => {
  it("主窗口等待 ready-to-show 再显示", () => {
    expect(source).toContain("show: false");
    expect(source).toContain("win.once('ready-to-show'");
  });

  it("冷启动计时在首帧可显示点输出，不在加载完成后冒充", () => {
    const readyBlock = source.slice(source.indexOf("win.once('ready-to-show'"));
    expect(readyBlock).toContain("COLD_START_MS=");
    expect(readyBlock).toContain("app.exit(0)");
  });

  it("首帧同时携带明度与壁纸主题种子，供内联启动层配色", () => {
    expect(source).toContain('url.searchParams.set("uwTheme", persisted.selection)');
    expect(source).toContain("uwTheme: persisted.selection");
  });
});
