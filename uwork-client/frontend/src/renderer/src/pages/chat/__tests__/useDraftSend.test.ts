import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDraftSend } from "../useDraftSend";

const input = { draftId: "draft-a", text: "首条消息", modelId: "model-a" };

function stubSend(result: unknown) {
  const send = vi.fn().mockResolvedValue(result);
  vi.stubGlobal("uwork", { chat: { send } });
  return send;
}

describe("useDraftSend", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("成功后进入 active 并保留顶层会话标识", async () => {
    stubSend({ status: 200, session_id: "sess-a", agent_id: "agent-a", bind_status: 200, body: {} });
    const { result } = renderHook(() => useDraftSend());
    await act(async () => { await result.current.send(input); });
    expect(result.current.state.status).toBe("active");
    expect(result.current.state.result).toMatchObject({ session_id: "sess-a", agent_id: "agent-a" });
  });

  it.each([
    [{ status: 409, code: "CHAT_SEND_FAILED", detail: "创建失败" }, "create_failed"],
    [{ status: 409, code: "CHAT_BIND_FAILED", session_id: "sess-a", agent_id: "agent-a", bind_status: 500 }, "create_failed"],
    [{ status: 409, code: "CHAT_RESULT_UNKNOWN", detail: "超时" }, "create_unknown"],
  ])("失败结果 %# 进入对应终态", async (outcome, status) => {
    const send = stubSend(outcome);
    const { result } = renderHook(() => useDraftSend());
    await act(async () => { await result.current.send(input); });
    expect(result.current.state.status).toBe(status);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("create_failed 可用同一草稿重试，create_unknown 不自动重放", async () => {
    const send = stubSend({ status: 409, code: "CHAT_SEND_FAILED", detail: "创建失败" });
    const { result } = renderHook(() => useDraftSend());
    await act(async () => { await result.current.send(input); });
    await act(async () => { await result.current.retry(); });
    expect(send).toHaveBeenCalledTimes(2);
    send.mockResolvedValue({ status: 409, code: "CHAT_RESULT_UNKNOWN" });
    await act(async () => { await result.current.send(input); });
    await act(async () => { await result.current.retry(); });
    expect(send).toHaveBeenCalledTimes(3);
  });
});
