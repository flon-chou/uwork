import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeStreamEvent } from "../../../../../shared/chat-events";
import { initialChatState, reduce } from "../reduce";

const fixture = readFileSync(path.join(__dirname, "../../../../../main/__tests__/fixtures/official-stream-frames.sse"), "utf8");

describe("块模型归约", () => {
  it("真实工具帧产生文本、思考/工具与提示块且不抛 JSON", () => {
    let state = initialChatState;
    for (const block of fixture.split("\n\n")) {
      const data = block.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim();
      if (!data) continue;
      state = reduce(state, normalizeStreamEvent(JSON.parse(data))!);
    }
    expect(state.items.length).toBeGreaterThan(0);
    expect(state.items.flatMap((item) => item.blocks).some((block) => block.type === "tool" && block.call.name === "Read")).toBe(true);
    expect(JSON.stringify(state)).not.toContain("fixture-note.txt");
  });

  it("待确认帧产生暂停说明且不提供允许/拒绝", () => {
    const state = reduce(initialChatState, { type: "REQUIRE_USER_CONFIRM", reply_id: "r1" });
    expect(state.awaitingConfirmation).toBe(true);
    expect(state.items[0]?.blocks[0]).toMatchObject({ type: "notice", text: expect.stringContaining("确认能力尚未开放") });
  });
});
