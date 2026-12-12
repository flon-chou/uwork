/** 助手消息渲染收敛：未改动的消息不随其它消息的流式更新而重渲染。
 *
 * 以「分段函数是否被调用」为可观察量（React.Profiler 的 onRender 在子树跳过渲染时也会触发，区分不了）。
 */
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { deriveRounds } from "../UWorkChatProvider";
import { AssistantMessageView } from "../blocks/Blocks";
import type { ChatItem } from "../model";

vi.mock("../UWorkChatProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../UWorkChatProvider")>();
  return { ...actual, deriveRounds: vi.fn(actual.deriveRounds) };
});

const item = (key: string, markdown: string): ChatItem => ({
  key, role: "assistant", message_id: key, reply_id: key, lifecycle: "completed",
  blocks: [{ type: "text", id: `${key}-b`, markdown, stream_state: "done" }],
  transport: "connected",
});

describe("助手消息渲染收敛", () => {
  it("未改动的助手消息不随其它消息更新而重渲染", () => {
    const spy = vi.mocked(deriveRounds);
    const a = item("a-1", "历史回答");
    const { rerender } = render(
      <>
        <AssistantMessageView item={a} />
        <AssistantMessageView item={item("b-1", "第一帧")} />
      </>,
    );
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockClear();
    // a 的字段与引用全等（toItem 每次新建对象）；b 的 blocks 换了新数组
    rerender(
      <>
        <AssistantMessageView item={{ ...a }} />
        <AssistantMessageView item={item("b-1", "第二帧")} />
      </>,
    );
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
