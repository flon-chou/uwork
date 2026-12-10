/** 用户显式折叠不被切段抢回（B4；§5.3「后续结果更新不抢用户显式折叠」/§9 W8）。 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AssistantMessageView } from "../blocks/Blocks";
import type { ChatBlock, ChatItem } from "../model";

function thinking(id: string): ChatBlock {
  return { type: "thinking", id, text: `想 ${id}`, stream_state: "done" };
}
function tool(id: string): ChatBlock {
  return { type: "tool", id, tool_call_id: id, title: "读取", summary: `读取 ${id}`, state: "success" };
}
function ask(id: string, state: "pending" | "answered"): ChatBlock {
  return {
    type: "ask", id, tool_call_id: id, state,
    questions: [{ question: "选哪个？", header: "方案", context: null, options: [], multi_select: false }],
  };
}
function item(blocks: ChatBlock[]): ChatItem {
  return {
    schema_version: 1, message_id: "m-1", reply_id: "r-1", role: "assistant",
    lifecycle: "running", blocks, key: "m-1", transport: "connected",
  } as ChatItem;
}

describe("过程组显式开合跨切段保持（B4）", () => {
  it("C 挂起时收起合并组，C 变已决切段后尾组不得重新自动展开", () => {
    const blocks = [thinking("A"), tool("B"), ask("C", "pending"), thinking("D"), tool("E")];
    const { rerender } = render(<AssistantMessageView item={item(blocks)} />);

    // C 挂起：A/B/D/E 合并为单组，用户显式收起
    const groupHead = document.querySelector("button.uw-step-group-head");
    expect(groupHead).not.toBeNull();
    fireEvent.click(groupHead!);
    expect(groupHead!.getAttribute("aria-expanded")).toBe("false");

    // C 变已决：切段为 chain_A + 回执 + chain_D，尾组 chain_D 无显式记录
    const decided = [thinking("A"), tool("B"), ask("C", "answered"), thinking("D"), tool("E")];
    rerender(<AssistantMessageView item={item(decided)} />);

    // 尾组不得因「忙态且末组」重新自动展开（用户显式折叠不被抢）
    // 切段后两个过程组的组头都不得被自动展开（chain_A 与 chain_D 皆为用户折叠过的组）
    const heads = [...document.querySelectorAll("button.uw-step-group-head")];
    expect(heads.length).toBe(2);
    expect(heads.every((node) => node.getAttribute("aria-expanded") === "false")).toBe(true);
  });
});
