// US-CLI-16 侧栏两组视图聚合（composeSidebar 纯逻辑）：官方会话×空间/绑定 →
// 上组「按会话」＋下组「自定义空间」。内核不可达时渲染层拿空视图兜底（IPC 半边）。

import { describe, expect, it } from "vitest";
import { composeSidebar } from "../chat-sidebar";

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

  it("空输入得到空视图（内核未就绪/无会话）", () => {
    expect(composeSidebar([], [], [])).toEqual({ by_session: [], spaces: [] });
  });
});
