// 根 Provider 回归：设置页等未局部包裹 AntdApp 的页面依赖根级 App 容器，
// App.useApp() 须能取到主题化 message/modal（而非运行期抛错）。

import { App as AntdApp, Button } from "antd";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { RootProviders } from "../main";

function Probe() {
  const { message, modal } = AntdApp.useApp();
  return (
    <>
      <Button onClick={() => message.warning("提示文案")}>提示</Button>
      <Button onClick={() => modal.confirm({ title: "确认标题", content: "确认内容" })}>
        确认
      </Button>
    </>
  );
}

describe("根 Provider", () => {
  it("App.useApp() 的 message/modal 在根级可用", async () => {
    render(
      <RootProviders>
        <Probe />
      </RootProviders>,
    );
    await userEvent.click(screen.getByRole("button", { name: /提\s*示/ }));
    expect(await screen.findByText("提示文案")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /确\s*认/ }));
    expect((await screen.findAllByText("确认标题")).length).toBeGreaterThan(0);
    expect(screen.getByText("确认内容")).toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelector(".ant-modal-wrap.ant-modal-centered")).not.toBeNull(),
    );
  });
});
