import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DangerButton } from "../DangerButton";
import { DataList } from "../DataList";
import { CardGrid } from "../CardGrid";
import { CardTitleButton } from "../CardTitleButton";
import { EmptyState } from "../EmptyState";
import { PageHeader } from "../PageHeader";

const items = [{ id: "1", title: "第一条" }, { id: "2", title: "第二条" }];

describe("基础组件", () => {
  it("DangerButton 未确认不执行，确认后执行", async () => {
    const onConfirm = vi.fn();
    render(<DangerButton confirmTitle="确认删除" confirmDescription="此操作不可撤销" onConfirm={onConfirm}>删除</DangerButton>);
    await userEvent.click(screen.getByRole("button", { name: /删\s*除/ }));
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole("button", { name: /确\s*认/ }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  });

  it("危险确认初始聚焦取消，Esc 不执行确认", async () => {
    const onConfirm = vi.fn();
    render(<DangerButton confirmTitle="确认删除" confirmDescription="此操作不可撤销" onConfirm={onConfirm}>删除</DangerButton>);
    await userEvent.click(screen.getByRole("button", { name: /删\s*除/ }));
    const cancel = await screen.findByRole("button", { name: /取\s*消/ });
    await waitFor(() => expect(cancel).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("DataList 区分加载、空与有数据", () => {
    const row = (item: (typeof items)[number]) => <div>{item.title}</div>;
    const view = render(<DataList items={[]} rowKey="id" loading render={row} />);
    expect(screen.getByRole("status")).toHaveAttribute("aria-label", "加载中");
    view.rerender(<DataList items={[]} rowKey="id" render={row} />);
    expect(screen.getByText("暂无内容")).toBeInTheDocument();
    view.rerender(<DataList items={items} rowKey="id" render={row} />);
    expect(screen.getByText("第一条")).toBeInTheDocument();
  });

  it("DataList 透传列表根与行容器类名", () => {
    const { container } = render(
      <DataList
        items={items}
        rowKey="id"
        className="list-x"
        itemClassName="row-x"
        render={(item) => <span>{item.title}</span>}
      />,
    );
    expect(container.querySelector(".ant-listy.list-x")).not.toBeNull();
    expect(container.querySelectorAll(".ant-listy-item.row-x")).toHaveLength(2);
  });

  it("CardGrid 卡片等高", () => {
    const { container } = render(<CardGrid minItemWidth={240}>{items.map((item) => <div key={item.id}>{item.title}</div>)}</CardGrid>);
    const grid = container.firstElementChild as HTMLElement;
    expect(grid).toHaveClass("uw-card-grid");
    expect(grid.style.gridTemplateColumns).toContain("240px");
  });

  it("CardTitleButton 使用语义按钮、共享类并保留禁用态", async () => {
    const onClick = vi.fn();
    const {rerender} = render(<CardTitleButton onClick={onClick}>模型名称</CardTitleButton>);
    const button = screen.getByTestId("card-title-button");
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveClass("uw-card-title-button");
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<CardTitleButton onClick={onClick} disabled>模型名称</CardTitleButton>);
    expect(button).toBeDisabled();
  });

  it("PageHeader 渲染标题、副标题与动作", () => {
    render(<PageHeader title="页面" sub="说明" actions={<button>操作</button>} />);
    expect(screen.getByRole("heading", { name: "页面" })).toBeInTheDocument();
    expect(screen.getByText("说明")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "操作" })).toBeInTheDocument();
  });

  it("EmptyState 渲染装饰图标、标题、说明与动作", () => {
    render(
      <EmptyState
        icon={<span data-testid="empty-icon" />}
        title="暂无内容"
        description="稍后再来看看"
        action={<button type="button">清除搜索</button>}
      />,
    );
    expect(screen.getByTestId("empty-icon").closest(".uw-empty-state-icon"))
      .toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("暂无内容")).toBeInTheDocument();
    expect(screen.getByText("稍后再来看看")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清除搜索" })).toBeInTheDocument();
  });
});
