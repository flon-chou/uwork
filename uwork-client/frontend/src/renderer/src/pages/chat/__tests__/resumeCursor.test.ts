import { describe, expect, it } from "vitest";
import { chooseResumeCursor } from "../resumeCursor";

describe("chooseResumeCursor：续订三分支", () => {
  it("无进行中轮：不补读增量，即使最后已知游标等于最新游标", () => {
    expect(chooseResumeCursor({
      hasCurrentRound: false,
      eventCursor: "c2",
      roundStartCursor: null,
      lastKnownCursor: "c2",
    })).toBeNull();
  });

  it("最后已知游标等于本轮起点：用最后已知游标", () => {
    expect(chooseResumeCursor({
      hasCurrentRound: true,
      eventCursor: "c2",
      roundStartCursor: "c2",
      lastKnownCursor: "c2",
    })).toBe("c2");
  });

  it("最后已知游标等于快照最新游标：用最后已知游标而非另取最新", () => {
    expect(chooseResumeCursor({
      hasCurrentRound: true,
      eventCursor: "c3",
      roundStartCursor: "c2",
      lastKnownCursor: "c3",
    })).toBe("c3");
  });

  it("跨轮或过期：用本轮起点游标，不用快照最新游标", () => {
    expect(chooseResumeCursor({
      hasCurrentRound: true,
      eventCursor: "c9",
      roundStartCursor: "c5",
      lastKnownCursor: "c1",
    })).toBe("c5");
  });

  it("最后已知游标为空：用本轮起点游标", () => {
    expect(chooseResumeCursor({
      hasCurrentRound: true,
      eventCursor: "c5",
      roundStartCursor: "c5",
      lastKnownCursor: null,
    })).toBe("c5");
  });

  it("首轮尚无 checkpoint（起点游标为空）：返回 null 从日志起点重放", () => {
    expect(chooseResumeCursor({
      hasCurrentRound: true,
      eventCursor: null,
      roundStartCursor: null,
      lastKnownCursor: null,
    })).toBeNull();
  });
});