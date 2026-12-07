/** 手动改名字素簇计数（与内核 regex \X 同口径；§8.17.5）。 */
import { describe, expect, it } from "vitest";
import { graphemeCount } from "../RenameSessionModal";

describe("graphemeCount", () => {
  it("按扩展字素簇计数（家庭 emoji 为 1，不按 UTF-16 长度）", () => {
    expect(graphemeCount("🧑‍👩‍👧‍👦")).toBe(1);
    expect(graphemeCount("abc")).toBe(3);
    expect(graphemeCount("é")).toBe(1);
  });
});