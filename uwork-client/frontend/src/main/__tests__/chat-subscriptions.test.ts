import { describe, expect, it, vi } from "vitest";
import { ChatSubscriptionRegistry } from "../chat-subscriptions";

describe("ChatSubscriptionRegistry：代际与所有权", () => {
  it("代际全局单调、stream_id 为十进制字符串；同会话重复 open 幂等不消耗代际", () => {
    const registry = new ChatSubscriptionRegistry();
    const first = registry.open("sess-a", 7);
    expect(first.existing).toBe(false);
    expect(first.entry.generation).toBe(1);
    expect(first.entry.streamId).toBe("1");

    const again = registry.open("sess-a", 7);
    expect(again.existing).toBe(true);
    expect(again.entry.streamId).toBe("1");

    const other = registry.open("sess-b", 7);
    expect(other.entry.generation).toBe(2);
    expect(other.entry.streamId).toBe("2");
  });

  it("任一时刻至多一条活跃：新会话顶替旧会话并返回 replaced（旧代际已 abort）", () => {
    const registry = new ChatSubscriptionRegistry();
    const cancelled: string[] = [];
    registry.setCancelListener((entry, reason) => cancelled.push(`${entry.streamId}:${reason}`));
    const first = registry.open("sess-a", 7);
    const second = registry.open("sess-b", 7);
    expect(second.replaced?.streamId).toBe(first.entry.streamId);
    expect(cancelled).toEqual([`${first.entry.streamId}:replaced`]);
    expect(first.entry.controller.signal.aborted).toBe(true);
    expect(registry.isCurrent(first.entry.streamId)).toBe(false);
    expect(registry.isCurrent(second.entry.streamId)).toBe(true);
  });

  it("乱序建立：旧代际响应迟到不能激活，只有当前代际可 active", () => {
    const registry = new ChatSubscriptionRegistry();
    const first = registry.open("sess-a", 7);
    // 显式取消后重开，旧代际响应迟到
    const closed = registry.close("sess-a", first.entry.streamId);
    expect(closed.result).toBe("cancelled");
    const second = registry.open("sess-a", 7);
    expect(second.entry.generation).toBe(2);
    expect(registry.activate(first.entry.streamId)).toBe(false);
    expect(registry.activate(second.entry.streamId)).toBe(true);
    expect(registry.isCurrent(first.entry.streamId)).toBe(false);
    expect(registry.isCurrent(second.entry.streamId)).toBe(true);
  });
});

describe("ChatSubscriptionRegistry：显式取消三语义与身份校验", () => {
  it("未加载 / 未订阅 / 已取消（重复取消幂等）", () => {
    const registry = new ChatSubscriptionRegistry();
    expect(registry.close("never", "1").result).toBe("not_loaded");

    registry.noteSnapshot("loaded", null);
    expect(registry.close("loaded", "99").result).toBe("not_subscribed");

    const opened = registry.open("loaded", 7);
    expect(registry.close("loaded", "99").result).toBe("not_subscribed"); // 错误代际不动活跃
    expect(registry.isCurrent(opened.entry.streamId)).toBe(true);

    expect(registry.close("loaded", opened.entry.streamId).result).toBe("cancelled");
    expect(registry.isCurrent(opened.entry.streamId)).toBe(false);
    expect(registry.close("loaded", opened.entry.streamId).result).toBe("cancelled");
  });

  it("凭会话 ID 关别人的代际被拒：活跃订阅保持", () => {
    const registry = new ChatSubscriptionRegistry();
    const first = registry.open("sess-a", 7);
    const closed = registry.close("sess-a", "999");
    expect(closed.result).toBe("not_subscribed");
    expect(registry.isCurrent(first.entry.streamId)).toBe(true);
    expect(first.entry.controller.signal.aborted).toBe(false);
  });
});

describe("ChatSubscriptionRegistry：游标与账号/窗口清理", () => {
  it("快照写入返回旧 last_known_cursor，再记录最新事件游标", () => {
    const registry = new ChatSubscriptionRegistry();
    expect(registry.noteSnapshot("sess-a", "c1")).toBeNull();
    expect(registry.noteSnapshot("sess-a", "c2")).toBe("c1");
    expect(registry.noteSnapshot("sess-a", undefined)).toBe("c2");
    expect(registry.getCursor("sess-a")).toBe("c2");
  });

  it("账号清理：取消活跃订阅并清空游标与会话认知", () => {
    const registry = new ChatSubscriptionRegistry();
    const cancelled: string[] = [];
    registry.setCancelListener((entry, reason) => cancelled.push(`${entry.streamId}:${reason}`));
    const opened = registry.open("sess-a", 7);
    registry.noteSnapshot("sess-a", "c1");
    registry.clearAccountState();
    expect(opened.entry.controller.signal.aborted).toBe(true);
    expect(registry.getCursor("sess-a")).toBeNull();
    expect(registry.close("sess-a", opened.entry.streamId).result).toBe("not_loaded");
    expect(cancelled).toEqual([`${opened.entry.streamId}:window`]);
  });

  it("窗口销毁只清该窗口订阅", () => {
    const registry = new ChatSubscriptionRegistry();
    const window7 = registry.open("sess-a", 7);
    // 全局至多一路：开第二路会顶替第一路，因此先测窗口 7 的单路
    registry.cancelForWindow(7);
    expect(registry.isCurrent(window7.entry.streamId)).toBe(false);
    expect(window7.entry.controller.signal.aborted).toBe(true);
  });

  it("drop 只按当前代际移除，不记录为主动取消", () => {
    const registry = new ChatSubscriptionRegistry();
    const opened = registry.open("sess-a", 7);
    expect(registry.drop("999")).toBeNull();
    expect(registry.drop(opened.entry.streamId)?.streamId).toBe(opened.entry.streamId);
    expect(registry.close("sess-a", opened.entry.streamId).result).toBe("not_subscribed");
  });
});