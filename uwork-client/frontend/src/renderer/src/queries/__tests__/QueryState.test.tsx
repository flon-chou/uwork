import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { UseQueryResult } from "@tanstack/react-query";
import { QueryState } from "../../components/QueryState";

function Probe({ fail = false, empty = false }: { fail?: boolean; empty?: boolean }) {
  const query = useQuery({
    queryKey: ["probe", fail, empty],
    queryFn: async () => {
      if (fail) throw new Error("网络不可达");
      return empty ? [] : [{ id: "1" }];
    },
    retry: false,
  });
  return <QueryState query={query} empty={(data) => data.length === 0}>{(data) => <div>数据 {data.length}</div>}</QueryState>;
}

function renderProbe(props: { fail?: boolean; empty?: boolean }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><Probe {...props} /></QueryClientProvider>);
}

describe("QueryState", () => {
  it("加载区暴露 aria-busy（C2）", () => {
    const pendingQuery = {isPending: true, isError: false, data: undefined} as unknown as UseQueryResult<unknown, Error>;
    const {container} = render(<QueryState query={pendingQuery}>{() => null}</QueryState>);
    expect(container.querySelector("[aria-busy=\"true\"]")).toBeInTheDocument();
  });

  it("失败显示产品文案与重试，原始信息进技术详情", async () => {
    renderProbe({ fail: true });
    expect(await screen.findByText("网络或服务暂不可用，请稍后重试。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeEnabled();
    expect(screen.queryByText("暂无内容")).toBeNull();
    await userEvent.click(screen.getByText("技术详情"));
    expect(await screen.findByText("网络不可达")).toBeInTheDocument();
  });

  it("空与有数据分别渲染", async () => {
    const first = renderProbe({ empty: true });
    expect(await screen.findByText("暂无内容")).toBeInTheDocument();
    first.unmount();
    renderProbe({});
    expect(await screen.findByText("数据 1")).toBeInTheDocument();
  });

  it("重试触发真实查询", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryFn = vi.fn().mockRejectedValueOnce(new Error("离线")).mockResolvedValueOnce([{ id: "1" }]);
    function RetryProbe() {
      const query = useQuery({ queryKey: ["retry-probe"], queryFn, retry: false });
      return <QueryState query={query}>{(data) => <div>恢复 {data.length}</div>}</QueryState>;
    }
    render(<QueryClientProvider client={client}><RetryProbe /></QueryClientProvider>);
    await screen.findByText("技术详情");
    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(await screen.findByText("恢复 1")).toBeInTheDocument();
    expect(queryFn).toHaveBeenCalledTimes(2);
  });
});

describe("QueryState 空态扩展（T14/C12）", () => {
  it("空态支持标题、说明、动作与刷新", async () => {
    const onRefresh = vi.fn();
    const emptyQuery = {isPending: false, isError: false, data: []} as unknown as UseQueryResult<string[], Error>;
    render(
      <QueryState
        query={emptyQuery}
        empty={(data) => data.length === 0}
        emptyTitle="还没有能力"
        emptyDescription="可从市场安装，或创建自定义能力"
        onRefresh={onRefresh}
      >
        {() => null}
      </QueryState>,
    );
    expect(screen.getByText("还没有能力")).toBeInTheDocument();
    expect(screen.getByText("可从市场安装，或创建自定义能力")).toBeInTheDocument();
    await Promise.resolve();
    expect(screen.getByRole("button", { name: /刷\s*新/ })).toBeInTheDocument();
  });

  it("错误显示产品文案，原始信息进技术详情", () => {
    const errorQuery = {isPending: false, isError: true, error: new Error("连接失败: ECONNREFUSED"), data: undefined} as unknown as UseQueryResult<string[], Error>;
    render(<QueryState query={errorQuery}>{() => null}</QueryState>);
    expect(screen.getByText("网络或服务暂不可用，请稍后重试。")).toBeInTheDocument();
    expect(screen.getByText("技术详情")).toBeInTheDocument();
    expect(screen.queryByText(/ECONNREFUSED/)).toBeNull();
  });
});
