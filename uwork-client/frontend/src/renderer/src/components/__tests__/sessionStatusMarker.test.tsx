import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { SidebarSessionView } from "../../api";
import { SessionDetails } from "../SessionDetails";
import { SessionStatusMarker } from "../SessionStatusMarker";
import { statusMarkerOf } from "../sessionStatus";

const SESSION: SidebarSessionView = {
  session_id: "s-1",
  agent_id: "a-1",
  name: "组建检索与汇总两人团队",
  updated_at: "2026-12-13T03:25:03Z",
  status: "sending",
  model: "model-a",
};

describe("会话状态标记（行尾状态槽与「会话详情」浮窗共用）", () => {
  it("五态映射：发送中/运行中＝转圈，等待确认＝橙点，失败＝红点，空闲＝中性点", () => {
    expect(statusMarkerOf("sending")).toBe("spinner");
    expect(statusMarkerOf("running")).toBe("spinner");
    expect(statusMarkerOf("awaiting_confirmation")).toBe("waiting");
    expect(statusMarkerOf("failed")).toBe("failed");
    expect(statusMarkerOf("idle")).toBe("idle");
  });

  it("标记形制唯一：转圈/橙点/绿点/红点/中性点，无另设异形标记", () => {
    const { container } = render(<SessionStatusMarker marker="spinner" />);
    expect(container.querySelector(".uw-session-status-spinner")).not.toBeNull();
    expect(container.querySelector(".uw-session-status")).not.toBeNull();
    expect(container.querySelector(".uw-session-status")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("浮窗状态行与行尾状态槽同形：发送中为转圈（不再用空心环）", async () => {
    render(
      <SessionDetails session={SESSION}>
        <span>{SESSION.name}</span>
      </SessionDetails>,
    );
    await userEvent.hover(screen.getByText(SESSION.name));
    const label = await screen.findByText("发送中");
    const row = label.parentElement!;
    expect(row.querySelector(".uw-session-status-spinner")).not.toBeNull();
    expect(row.querySelector(".uw-session-status-sending")).toBeNull();
  });

  it("浮窗失败态为红点，空闲态为中性点", async () => {
    const { unmount } = render(
      <SessionDetails session={{ ...SESSION, status: "failed" }}>
        <span>失败任务</span>
      </SessionDetails>,
    );
    await userEvent.hover(screen.getByText("失败任务"));
    const failedLabel = await screen.findByText("失败");
    expect(failedLabel.parentElement!.querySelector(".uw-session-status-failed")).not.toBeNull();
    unmount();

    render(
      <SessionDetails session={{ ...SESSION, status: "idle" }}>
        <span>空闲任务</span>
      </SessionDetails>,
    );
    await userEvent.hover(screen.getByText("空闲任务"));
    const idleLabel = await screen.findByText("空闲");
    expect(idleLabel.parentElement!.querySelector(".uw-session-status-idle")).not.toBeNull();
  });
});
