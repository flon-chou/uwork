import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  ModelPicker,
  applySpaceModelPolicy,
  modelSwitchPresentation,
  resolveComposerModel,
} from "../ModelPicker";
import type { ModelRow } from "../../api";

const model = (id: string, available = true): ModelRow => ({
  model_id: id, model_class: "openai_chat", label: id, status: "active",
  context_size: 100000, output_size: 10000, supports_thinking: false,
  thinking_forced: false, budget_only: false, is_available: available,
  unavailable_reason: available ? null : "模型下线", display_group: null,
  sort_order: 0, default_level: "off", default_window_ratio: 0.8,
  level_map: {}, thinking_ineffective_risk: false, price: null,
  slider_bounds: null, level_labels: {}, has_official_card: true,
});

function wrapper(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("ModelPicker", () => {
  it("不可用模型不进入下拉，点击可用模型才回调", async () => {
    const change = vi.fn();
    wrapper(<ModelPicker models={[model("m-a"), model("m-b", false)]} value="m-a" onChange={change} />);
    await userEvent.click(screen.getByLabelText("模型"));
    expect(document.querySelector(".ant-select-item-option")).toHaveTextContent("m-a");
    expect(screen.queryByText("m-b")).toBeNull();
    expect(screen.queryByText("模型下线")).toBeNull();
    expect(document.querySelector(".ant-select-item-option-disabled")).toBeNull();
    expect(change).not.toHaveBeenCalled();
  });

  it("加载中显示禁用模型态", () => {
    wrapper(<ModelPicker models={[]} value={null} onChange={vi.fn()} loading />);
    expect(screen.getByRole("button", { name: "模型加载中…" })).toBeDisabled();
  });

  it("空目录区分平台未配置与目录不可达", () => {
    const { unmount } = wrapper(
      <ModelPicker models={[]} value={null} onChange={vi.fn()} catalogUnavailable={false} />,
    );
    expect(screen.getByRole("button", { name: "暂无可用模型" })).toHaveAttribute(
      "title", "平台尚未配置可用模型",
    );
    unmount();
    wrapper(<ModelPicker models={[]} value={null} onChange={vi.fn()} catalogUnavailable />);
    expect(screen.getByRole("button", { name: "模型目录暂不可达" })).toHaveAttribute(
      "title", "模型目录暂不可达，请检查网络后重试",
    );
  });

  it("目录不可达时官方卡也不进入下拉", () => {
    wrapper(<ModelPicker models={[model("m-a")]} value="m-a" onChange={vi.fn()} catalogUnavailable />);
    expect(screen.getByRole("button", { name: "模型目录暂不可达" })).toBeDisabled();
    expect(screen.queryByLabelText("模型")).toBeNull();
    expect(screen.queryByText("m-a")).toBeNull();
  });

  it("每次可用模型选择只回调一次", async () => {
    const change = vi.fn();
    wrapper(<ModelPicker models={[model("m-a"), model("m-b")]} value="m-a" onChange={change} />);
    await userEvent.click(screen.getByLabelText("模型"));
    const option = Array.from(document.querySelectorAll(".ant-select-item-option"))
      .find((node) => node.textContent?.includes("m-b"));
    expect(option).toBeDefined();
    await userEvent.click(option as Element);
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledWith("m-b");
  });

  it("个人空间不套组织策略，组织空间按授权交集", () => {
    const models = [model("m-a"), model("m-b")];
    expect(applySpaceModelPolicy(models, undefined).map((row) => row.model_id))
      .toEqual(["m-a", "m-b"]);
    expect(applySpaceModelPolicy(models, {
      id: "s1", name: "个人", owner_type: "account", owner_id: "a1",
    }).map((row) => row.model_id)).toEqual(["m-a", "m-b"]);
    const filtered = applySpaceModelPolicy(models, {
      id: "s2", name: "组织", owner_type: "organization", owner_id: "org1",
      allowed_model_ids: ["m-b"],
    });
    expect(filtered[0]).toMatchObject({ model_id: "m-a", is_available: false });
    expect(filtered[0].unavailable_reason).toBe("组织未授权");
    expect(filtered[1].is_available).toBe(true);
  });

  it("组织空间禁用自定义模型，个人空间保持可用", () => {
    const custom = { ...model("custom:m1"), source: "custom" } as ModelRow;
    const organization = {
      id: "sp", name: "组织", owner_type: "organization", owner_id: "o1", allowed_model_ids: null,
    };
    expect(applySpaceModelPolicy([custom], organization)[0]).toMatchObject({
      is_available: false,
      unavailable_reason: "组织空间不可用自定义模型",
    });
    expect(applySpaceModelPolicy([custom], {
      id: "sp", name: "个人", owner_type: "account",
    })[0].is_available).toBe(true);
  });

  it("默认模型重新校验目录与组织策略，不可用时回落首个可用模型", () => {
    const models = [model("m-a"), model("m-b", false), model("m-c")];
    expect(resolveComposerModel(models, "m-b", undefined)).toBe("m-a");
    expect(resolveComposerModel(models, "m-c", {
      id: "s", name: "组织", owner_type: "organization", owner_id: "org",
      allowed_model_ids: ["m-a"],
    })).toBe("m-a");
  });

  it("五个切换结果映射四个呈现，冲突不重试", () => {
    expect(modelSwitchPresentation({ status: 200, body: { status: "applied" } }))
      .toMatchObject({ kind: "success" });
    expect(modelSwitchPresentation({ status: 409, body: { status: "conflict" } }))
      .toMatchObject({ kind: "conflict" });
    expect(modelSwitchPresentation({ status: 422, body: { status: "invalid" } }))
      .toMatchObject({ kind: "invalid" });
    expect(modelSwitchPresentation({ status: 404, body: { status: "not_found" } }))
      .toMatchObject({ kind: "error" });
    expect(modelSwitchPresentation({ status: 502, body: { status: "failed" } }))
      .toMatchObject({ kind: "error" });
  });
});
