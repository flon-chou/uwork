import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlansSection } from "../PlansSection";

const version = (id: string, cycle: string) => ({
  plan_version_id: id, version: 1, price: "10", currency: "CNY", billing_cycle: cycle,
  credits_included: 50, validity_days: 30, seat_count: 1, limits: [],
});

afterEach(() => vi.unstubAllGlobals());

describe("PlansSection", () => {
  it("只展示个人月付与年付，不展示季度付、团队或一次性套餐", async () => {
    const createOrder = vi.fn();
    vi.stubGlobal("uwork", { billing: {
      plans: () => Promise.resolve({ status: 200, body: [
        { plan_id: "p1", code: "个人套餐", audience: "personal", versions: [version("monthly", "monthly"), version("yearly", "yearly"), version("once", "one_time")] },
        { plan_id: "p2", code: "团队套餐", audience: "organization", versions: [version("team", "monthly")] },
        { plan_id: "p3", code: "体验套餐", audience: "trial", versions: [version("trial", "monthly")] },
      ] }),
      createOrder,
    } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><PlansSection /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByTestId("plan-card-monthly")).toBeInTheDocument();
    expect(screen.getByTestId("plan-card-yearly")).toBeInTheDocument();
    expect(screen.queryByTestId("plan-card-once")).toBeNull();
    expect(screen.queryByTestId("plan-card-team")).toBeNull();
    expect(screen.queryByText(/季度/)).toBeNull();
    expect(createOrder).not.toHaveBeenCalled();
  });
});
