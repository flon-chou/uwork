import { describe, expect, it, vi } from "vitest";
import { DraftSessionRegistry } from "../draft-session";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("DraftSessionRegistry", () => {
  it("同一 draftId 的并发创建在首个异步步骤前完成单飞登记", async () => {
    const registry = new DraftSessionRegistry();
    const gate = deferred<void>();
    const create = vi.fn(async () => {
      await gate.promise;
      return { session_id: "session-a", agent_id: "agent-a" };
    });
    const first = registry.ensure("draft-a", create);
    const second = registry.ensure("draft-a", create);
    await Promise.resolve();
    expect(create).toHaveBeenCalledTimes(1);
    gate.resolve();
    await expect(first).resolves.toEqual({ session_id: "session-a", agent_id: "agent-a" });
    await expect(second).resolves.toEqual({ session_id: "session-a", agent_id: "agent-a" });
    await expect(registry.ensure("draft-a", create)).resolves.toEqual({
      session_id: "session-a", agent_id: "agent-a",
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("创建失败删除登记，同一草稿可重新尝试", async () => {
    const registry = new DraftSessionRegistry();
    const create = vi.fn()
      .mockRejectedValueOnce(new Error("创建失败"))
      .mockResolvedValueOnce({ session_id: "session-b", agent_id: "agent-b" });
    await expect(registry.ensure("draft-b", create)).rejects.toThrow("创建失败");
    await expect(registry.ensure("draft-b", create)).resolves.toEqual({
      session_id: "session-b", agent_id: "agent-b",
    });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("绑定状态按草稿保留，重试只补绑定", async () => {
    const registry = new DraftSessionRegistry();
    await registry.ensure("draft-c", async () => ({ session_id: "session-c", agent_id: "agent-c" }));
    const entry = registry.get("draft-c");
    expect(entry).toMatchObject({ session_id: "session-c", agent_id: "agent-c" });
    if (entry === undefined) throw new Error("草稿登记不存在");
    entry.bind_status = 200;
    expect(registry.get("draft-c")?.bind_status).toBe(200);
  });
});
