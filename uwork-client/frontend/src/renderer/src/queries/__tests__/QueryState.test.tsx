import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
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
  it("失败显示原因与重试，不显示空态", async () => {
    renderProbe({ fail: true });
    expect(await screen.findByText("网络不可达")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeEnabled();
    expect(screen.queryByText("暂无内容")).toBeNull();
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
    await screen.findByText("离线");
    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(await screen.findByText("恢复 1")).toBeInTheDocument();
    expect(queryFn).toHaveBeenCalledTimes(2);
  });
});
