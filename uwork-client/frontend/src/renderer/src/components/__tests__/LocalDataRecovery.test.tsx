// 本地数据清除恢复面：不暴露内部阶段枚举，失败文案用产品语言而非异常原文。

import { App as AntdApp } from "antd";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalDataRecovery } from "../LocalDataRecovery";

const operation = {
  operation_id: "op-1",
  account_id: "acct-1",
  categories: ["当前账号本地数据"],
  phase: "deleting",
  status: "running" as const,
  updated_at: "2026-12-25T00:00:00Z",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LocalDataRecovery", () => {
  it("不显示内部阶段值；继续/停止失败给产品文案，不直出异常原文", async () => {
    vi.stubGlobal("uwork", {
      localData: {
        getClear: vi.fn(async () => operation),
        continueClear: vi.fn(async () => { throw new Error("EACCES internal path leak"); }),
        stopClear: vi.fn(async () => { throw new Error("EPERM internal path leak"); }),
      },
    });
    render(
      <AntdApp>
        <MemoryRouter><LocalDataRecovery /></MemoryRouter>
      </AntdApp>,
    );

    const scope = await screen.findByText(/剩余范围/);
    expect(scope).toHaveTextContent("当前账号本地数据");
    expect(scope).not.toHaveTextContent("deleting");
    expect(scope).not.toHaveTextContent("阶段");

    await userEvent.click(screen.getByRole("button", { name: /继续清除/ }));
    expect(await screen.findByText("继续清除失败，请稍后重试")).toBeInTheDocument();
    expect(screen.queryByText(/EACCES|internal path leak/)).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /停止清除并保留剩余/ }));
    const dialog = await screen.findByRole("dialog", { name: "确认停止清除" });
    await userEvent.click(dialog.querySelector(".ant-btn-primary") as HTMLElement);
    await waitFor(() =>
      expect(screen.getByText("停止清除失败，请稍后重试")).toBeInTheDocument());
    expect(screen.queryByText(/EPERM|internal path leak/)).toBeNull();
  });
});
