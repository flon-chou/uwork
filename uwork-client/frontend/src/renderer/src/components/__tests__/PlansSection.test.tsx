import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlansSection } from "../PlansSection";

const plan = (
  id: string,
  cycle: string,
  audience = "personal",
  status: "active" | "disabled" = "active",
) => ({
  plan_id: id, name: id, audience, status, price: 10, currency: "CNY", billing_cycle: cycle,
  credits_included: 50, bonus_credits: 0, validity_days: 30, seat_count: null, config_version: 1,
});

afterEach(() => vi.unstubAllGlobals());

describe("PlansSection", () => {
  it("只展示个人月付与年付，不展示季度付、团队或一次性套餐", async () => {
    const createOrder = vi.fn();
    vi.stubGlobal("uwork", { billing: {
      plans: () => Promise.resolve({ status: 200, body: [
        plan("monthly", "monthly"),
        plan("yearly", "yearly"),
        plan("quarterly", "quarterly"),
        plan("once", "one_time"),
        plan("disabled", "monthly", "personal", "disabled"),
        plan("team", "monthly", "organization"),
        plan("trial", "monthly", "trial"),
      ] }),
      createOrder,
    } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><PlansSection /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByTestId("plan-card-monthly")).toBeInTheDocument();
    expect(screen.getByTestId("plan-card-yearly")).toBeInTheDocument();
    expect(screen.queryByTestId("plan-card-quarterly")).toBeNull();
    expect(screen.queryByTestId("plan-card-once")).toBeNull();
    expect(screen.queryByTestId("plan-card-disabled")).toBeNull();
    expect(screen.queryByTestId("plan-card-team")).toBeNull();
    expect(screen.queryByText(/季度/)).toBeNull();
    expect(createOrder).not.toHaveBeenCalled();
  });
});
