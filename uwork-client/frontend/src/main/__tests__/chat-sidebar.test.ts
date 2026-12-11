// US-CLI-16 侧栏两组视图聚合＋US-CLI-83 草稿进入决策。

import { describe, expect, it } from "vitest";
import { composeSidebar, planChatEntry } from "../chat-sidebar";

const SESSION_A = { session_id: "sess-a", is_running: true, session: { id: "sess-a", agent_id: "agent-1", updated_at: "2026-11-24T07:05:00Z", config: { name: "通知口径整理", chat_model_config: { model: "model-a" } } } };
const SESSION_B = { agent_id: "agent-1", status: "awaiting_permission", session: { id: "sess-b", name: "纪要提取", updated_at: "2026-11-24T07:06:00Z", config: { chat_model_config: { model: "model-b" } } } };
const SESSION_C = { session_id: "sess-c", agent_id: "agent-2", session: { id: "sess-c", config: { name: "" } } };

const SPACES = [
  { id: "sp-default", kind: "default", status: "active", name: "默认空间 · 1" },
  { id: "sp-work", kind: "normal", status: "active", name: "公文整理", icon: "doc", color: "seal" },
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
    expect(view.by_session[0]).toMatchObject({
      agent_id: "agent-1", name: "通知口径整理", updated_at: "2026-11-24T07:05:00Z",
      status: "running", model: "model-a",
    });
    // 包装项缺 session_id/agent_id 时回退嵌套字段；空名保留原值由渲染层兜底
    expect(view.by_session[1]).toMatchObject({
      agent_id: "agent-2", name: "", status: "idle", model: "", updated_at: "",
    });
    expect(view.spaces).toHaveLength(1); // 归档空间与默认空间不进下组
    expect(view.spaces[0]).toMatchObject({
      space_id: "sp-work", name: "公文整理", icon: "doc", color: "seal",
    });
    expect(view.spaces[0].sessions.map((s) => s.session_id)).toEqual(["sess-b"]);
    // 会话行携带绑定空间 id（含默认空间）：工作区文件面板据此跟随会话工作目录；未绑定不携带
    expect(view.by_session[1].space_id).toBe("sp-default");
    expect(view.by_session[0].space_id).toBeUndefined();
    expect(view.spaces[0].sessions[0].space_id).toBe("sp-work");
    expect(view.spaces[0].sessions[0]).toMatchObject({
      name: "纪要提取", status: "awaiting_confirmation", model: "model-b",
      updated_at: "2026-11-24T07:06:00Z",
    });
  });

  it("五态种子优先于官方 is_running：phase/waiting/sending 与修订号透传", () => {
    const view = composeSidebar(
      [{
        agent_id: "agent-1",
        items: [
          {
            ...SESSION_A, phase: "running", waiting: true, status_revision: 7,
            unread_position: "reply-1", last_terminal_state: "completed",
          },
          {
            ...SESSION_B, phase: "sending", waiting: false, status_revision: 8,
          },
          {
            ...SESSION_C, phase: "idle", waiting: false, status_revision: 9,
            unread_position: "reply-9",
          },
        ],
      }],
      SPACES,
      [],
    );
    expect(view.by_session.map((row) => [row.status, row.phase, row.waiting, row.status_revision])).toEqual([
      ["awaiting_confirmation", "running", true, 7],
      ["sending", "sending", false, 8],
      ["idle", "idle", false, 9],
    ]);
    expect(view.by_session.map((row) => row.unread_position)).toEqual(["reply-1", undefined, "reply-9"]);
  });

  it("会话 name 取内核 title 投影（官方名占位期间显示临时标题）", () => {
    const view = composeSidebar(
      [{
        agent_id: "agent-1",
        items: [{
          ...SESSION_A,
          title: "临时标题投影",
          session: {
            ...SESSION_A.session,
            config: { ...SESSION_A.session.config, name: "2026-12-07 10:00:00" },
          },
        }],
      }],
      SPACES,
      [],
    );
    expect(view.by_session[0]?.name).toBe("临时标题投影");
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

  it("已归档会话不进入任何侧栏分组", () => {
    const view = composeSidebar(
      [{ agent_id: "agent-1", items: [SESSION_A, SESSION_B] }],
      SPACES,
      [{ session_id: "sess-b", space_id: "sp-work" }],
      new Set(["sess-a", "sess-b"]),
    );
    expect(view.by_session).toEqual([]);
    expect(view.spaces.flatMap((space) => space.sessions)).toEqual([]);
  });

  it("空输入得到空视图（无会话）", () => {
    expect(composeSidebar([], [], [])).toEqual({ by_session: [], spaces: [] });
  });
});

describe("planChatEntry：新会话进草稿，既有空间会话复用", () => {
  const ctx = {
    sessions: ["s3", "s2", "s1"],
    bindings: new Map([["s3", "sp-work"], ["s2", "sp-default-2"]]),
  };

  it("fresh 与未指定空间都只返回草稿", () => {
    expect(planChatEntry({ fresh: true }, ctx)).toEqual({ action: "draft" });
    expect(planChatEntry({}, ctx)).toEqual({ action: "draft" });
  });

  it("指定空间复用该空间最近会话，不改归属", () => {
    expect(planChatEntry({ spaceId: "sp-work" }, ctx))
      .toEqual({ action: "reuse", session_id: "s3" });
  });

  it("指定空空间与无会话都返回草稿，不预建", () => {
    expect(planChatEntry({ spaceId: "sp-other" }, ctx)).toEqual({ action: "draft" });
    expect(planChatEntry({}, { sessions: [], bindings: new Map() }))
      .toEqual({ action: "draft" });
  });
});
