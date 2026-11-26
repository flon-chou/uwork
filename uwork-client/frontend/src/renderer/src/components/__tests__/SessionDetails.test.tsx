import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { SessionDetails } from "../SessionDetails";
import type { SidebarSessionView } from "../../api";

const session: SidebarSessionView = {
  session_id: "s1", agent_id: "a1", name: "完整的会话标题", updated_at: "2026-11-24T07:05:00Z",
  status: "running", model: "model-a",
};

describe("SessionDetails", () => {
  it("悬停显示完整字段", async () => {
    render(<SessionDetails session={session} spaceName="公文整理"><button>标题</button></SessionDetails>);
    await userEvent.hover(screen.getByRole("button", { name: "标题" }));
    expect(await screen.findByText("完整的会话标题")).toBeInTheDocument();
    expect(screen.getByText(/2026-11-24/)).toBeInTheDocument();
    expect(screen.getByText("model-a")).toBeInTheDocument();
    expect(screen.getByText("运行中")).toBeInTheDocument();
    expect(screen.getByText("公文整理")).toBeInTheDocument();
  });

  it("键盘聚焦也可打开", async () => {
    render(<SessionDetails session={session}><button>标题</button></SessionDetails>);
    screen.getByRole("button", { name: "标题" }).focus();
    expect(await screen.findByText("完整的会话标题")).toBeInTheDocument();
  });
});
