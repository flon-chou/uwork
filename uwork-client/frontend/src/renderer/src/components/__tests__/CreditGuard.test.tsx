// T-d06（US-CLI-46 积分不足拦截·前端层）：三层拦截的前端半边——发送被拒提示
// （BILLING_INSUFFICIENT_CREDIT/BILLING_QUOTA_EXCEEDED 分型文案）、优雅收尾展示
// （finished_reason=partial_due_to_credit：因积分耗尽提前结束、已得输出保留、
// 尾差平台承担说明）、「继续此任务」新轮入口（用户手动触发；充值后不自动续跑）。
// 内核预检拒绝接线（proxy.py 透传层）内核零增量禁改——移交统筹（报告注明）；
// 云端层既有 e2e-l5 不回退。

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { CreditBlockBanner } from "../CreditGuard";

function renderBanner(props: Parameters<typeof CreditBlockBanner>[0]) {
  return render(
    <MemoryRouter>
      <CreditBlockBanner {...props} />
    </MemoryRouter>,
  );
}

describe("积分拦截前端提示（T-d06 前端层）", () => {
  it("个人余额不足：拦截提示＋充值入口", () => {
    renderBanner({ kind: "insufficient_credit" });
    const banner = screen.getByTestId("credit-block");
    expect(within(banner).getByText(/积分不足/)).toBeInTheDocument();
    expect(within(banner).getByText(/发送新消息将被拦截/)).toBeInTheDocument();
    expect(within(banner).getByRole("link", { name: /去充值/ })).toHaveAttribute("href", "/billing");
  });

  it("组织额度用尽：不引导自购，展示申请入口文案", () => {
    renderBanner({ kind: "quota_exceeded" });
    const banner = screen.getByTestId("credit-block");
    expect(within(banner).getByText(/本月组织额度已用完/)).toBeInTheDocument();
    expect(within(banner).getByText(/联系管理员申请额度/)).toBeInTheDocument();
    // 负例：不出现「充值/购买」自购引导
    expect(within(banner).queryByText(/充值/)).not.toBeInTheDocument();
    expect(within(banner).queryByText(/购买/)).not.toBeInTheDocument();
  });

  it("优雅收尾（partial_due_to_credit）：因积分耗尽提前结束＋已得输出保留＋尾差平台承担", () => {
    renderBanner({ kind: "partial_round" });
    const banner = screen.getByTestId("credit-block");
    expect(within(banner).getByText(/因积分耗尽提前结束/)).toBeInTheDocument();
    expect(within(banner).getByText(/已生成内容已保留/)).toBeInTheDocument();
    expect(within(banner).getByText(/差额由平台承担/)).toBeInTheDocument();
  });

  it("「继续此任务」＝新轮入口：仅用户点击触发（充值后不自动续跑）", async () => {
    const user = userEvent.setup();
    const onContinue = vi.fn();
    renderBanner({ kind: "partial_round", onContinue });
    const banner = screen.getByTestId("credit-block");
    await user.click(within(banner).getByRole("button", { name: /继续此任务/ }));
    expect(onContinue).toHaveBeenCalledTimes(1);
    // 不自动续跑：无自动重发逻辑（渲染期间不触发回调）
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it("继续入口说明：充值后需手动继续（新轮重新计费，不追偿）", () => {
    renderBanner({ kind: "partial_round", onContinue: () => {} });
    const banner = screen.getByTestId("credit-block");
    expect(within(banner).getByText(/充值后手动继续/)).toBeInTheDocument();
    expect(within(banner).getByText(/新轮重新发起/)).toBeInTheDocument();
  });
});
