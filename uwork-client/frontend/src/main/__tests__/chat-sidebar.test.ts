// US-CLI-16 侧栏两组视图聚合（composeSidebar 纯逻辑）＋进入会话决策（planEnter）：
// 官方会话×空间/绑定 → 上组「按会话」＋下组「自定义空间」；planEnter 决定复用还是新建、
// 是否落绑定——任何路径都不得改变既有会话的空间归属（归属变更只走 migrate，US-CLI-17）。

import { describe, expect, it } from "vitest";
import { composeSidebar, planEnter } from "../chat-sidebar";

const SESSION_A = { session_id: "sess-a", session: { id: "sess-a", agent_id: "agent-1", config: { name: "通知口径整理" } } };
const SESSION_B = { agent_id: "agent-1", session: { id: "sess-b", name: "纪要提取" } };
const SESSION_C = { session_id: "sess-c", agent_id: "agent-2", session: { id: "sess-c", config: { name: "" } } };

const SPACES = [
  { id: "sp-default", kind: "default", status: "active", name: "默认空间 · 1" },
  { id: "sp-work", kind: "normal", status: "active", name: "公文整理" },
  { id: "sp-arch", kind: "normal", status: "archived", name: "已归档空间" },
];

describe("composeSidebar：两组归类", () => {
  it("未绑定的会话与绑默认空间的会话进「按会话」；绑自定义空间的会话挂到对应空间", () => {
    const view = composeSidebar(
      [{ agent_id: "agent-1", items: [SESSION_A, SESSION_B] }, { agent_id: "agent-2", items: [SESSION_C] }],
      SPACES,
      [
        { session_id: "sess-b", space_id: "sp-work" },
        { session_id: "sess-c", space_id: "sp-default" },
      ],
    );
    expect(view.by_session.map((s) => s.session_id)).toEqual(["sess-a", "sess-c"]);
    expect(view.by_session[0]).toMatchObject({ agent_id: "agent-1", name: "通知口径整理" });
    // 包装项缺 session_id/agent_id 时回退嵌套字段；空名保留原值由渲染层兜底
    expect(view.by_session[1]).toMatchObject({ agent_id: "agent-2", name: "" });
    expect(view.spaces).toHaveLength(1); // 归档空间与默认空间不进下组
    expect(view.spaces[0]).toMatchObject({ space_id: "sp-work", name: "公文整理" });
    expect(view.spaces[0].sessions.map((s) => s.session_id)).toEqual(["sess-b"]);
    expect(view.spaces[0].sessions[0].name).toBe("纪要提取");
  });

  it("绑定指向不存在/非 normal 空间时按「按会话」兜底，不丢会话", () => {
    const view = composeSidebar(
      [{ agent_id: "agent-1", items: [SESSION_A] }],
      SPACES,
      [{ session_id: "sess-a", space_id: "sp-gone" }],
    );
    expect(view.by_session.map((s) => s.session_id)).toEqual(["sess-a"]);
    expect(view.spaces[0].sessions).toHaveLength(0);
  });

  it("空输入得到空视图（无会话）", () => {
    expect(composeSidebar([], [], [])).toEqual({ by_session: [], spaces: [] });
  });
});

describe("planEnter：进入会话决策（不改既有归属）", () => {
  // 会话按新→旧；s3 属自定义空间 sp-work，s2 是自己的默认空间，s1 无归属
  const ctx = {
    sessions: ["s3", "s2", "s1"],
    bindings: new Map([
      ["s3", "sp-work"],
      ["s2", "sp-default-2"],
    ]),
  };

  it("fresh：总是新建；未指定空间落按会话默认空间，指定空间绑该空间", () => {
    expect(planEnter({ fresh: true }, ctx)).toEqual({ action: "create", bind: "default" });
    expect(planEnter({ fresh: true, spaceId: "sp-work" }, ctx)).toEqual({
      action: "create",
      bind: "space",
    });
  });

  it("未指定空间：复用最近会话；它已有归属时不再绑定（内核 bind 对非本会话默认空间不幂等）", () => {
    // 最近会话 s3 属自定义空间——回归守卫：此前实现会对它再调 bind，把它挪进新的默认空间
    expect(planEnter({}, ctx)).toEqual({ action: "reuse", session_id: "s3", bind: "none" });
    expect(planEnter({}, { sessions: ["s2"], bindings: ctx.bindings })).toEqual({
      action: "reuse",
      session_id: "s2",
      bind: "none",
    });
  });

  it("未指定空间：最近会话无任何归属时才落按会话默认空间（US-CLI-16 首条 GWT）", () => {
    expect(planEnter({}, { sessions: ["s1"], bindings: ctx.bindings })).toEqual({
      action: "reuse",
      session_id: "s1",
      bind: "default",
    });
  });

  it("指定空间：复用该空间内最近的会话，不改别的会话的归属", () => {
    expect(planEnter({ spaceId: "sp-work" }, ctx)).toEqual({
      action: "reuse",
      session_id: "s3",
      bind: "none",
    });
  });

  it("指定空间但该空间还没有会话：新建并绑定，绝不把最近的会话挪过来", () => {
    // 回归守卫：此前实现会复用全局最近会话 s3 并把它重新绑定到目标空间
    expect(planEnter({ spaceId: "sp-other" }, ctx)).toEqual({
      action: "create",
      bind: "space",
    });
  });

  it("没有任何会话：新建", () => {
    expect(planEnter({}, { sessions: [], bindings: new Map() })).toEqual({
      action: "create",
      bind: "default",
    });
  });
});
