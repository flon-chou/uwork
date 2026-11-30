import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ModelPicker,
  applySpaceModelPolicy,
  modelSwitchPresentation,
  resolveComposerModel,
} from "../ModelPicker";
import type { ModelRow } from "../../api";

const model = (id: string, available = true): ModelRow => ({
  model_id: id,
  model_class: "openai_chat",
  label: id,
  provider: "deepseek",
  icon_url: "https://cloud.test/model-icons/deepseek.svg",
  status: "active",
  context_size: 100000,
  output_size: 10000,
  supports_thinking: false,
  thinking_forced: false,
  budget_only: false,
  is_available: available,
  unavailable_reason: available ? null : "模型下线",
  display_group: null,
  sort_order: 0,
  default_level: "off",
  default_window_tokens: 102400,
  level_map: {},
  price: null,
  slider_bounds: null,
  level_labels: {},
  has_official_card: true,
});

const custom = (id: string): ModelRow => ({
  ...model(id),
  source: "custom",
  provider: "deepseek",
  icon_url: null,
  label: "我的模型",
  credential_id: "cred-1",
  credential_type: "uwork_byok_credential",
  upstream_model: "upstream-model",
});

function wrapper(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Routes>
          <Route path="/" element={ui} />
          <Route path="/settings/models" element={<div>设置模型页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openPicker() {
  await userEvent.click(screen.getByRole("button", { name: "模型" }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function chooseTab(label: string) {
  const tab = screen.getByRole("radio", { name: label }).closest("label");
  if (tab === null) throw new Error(`${label} 分段缺少可见标签`);
  await userEvent.click(tab);
}

describe("ModelPicker", () => {
  it("平台模型触发器与选项展示供应商品牌图标", async () => {
    wrapper(<ModelPicker models={[model("deepseek-chat")]} value="deepseek-chat" onChange={vi.fn()} />);

    const trigger = screen.getByRole("button", { name: "模型" });
    expect(within(trigger).getByAltText("")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
    await openPicker();
    const option = screen.getByRole("option", { name: "deepseek-chat" });
    expect(within(option).getByAltText("")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
  });

  it("自定义模型按供应商预设展示品牌图标", async () => {
    vi.stubGlobal("uwork", {
      customModels: {
        providers: vi.fn(async () => ({
          status: 200,
          body: { providers: [{
            provider: "deepseek",
            label: "DeepSeek",
            protocol: "openai",
            base_url: "https://api.deepseek.com",
            key_url: "https://platform.deepseek.com/api_keys",
            icon_url: "https://cloud.test/model-icons/deepseek.svg",
          }] },
        })),
      },
    });
    wrapper(<ModelPicker models={[custom("custom:m1")]} value="custom:m1" onChange={vi.fn()} />);
    await openPicker();

    const option = screen.getByRole("option", { name: /我的模型/ });
    expect(within(option).getByAltText("")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
  });

  it("默认页列平台模型，自定义页列自定义模型并标免积分", async () => {
    const change = vi.fn();
    wrapper(
      <ModelPicker
        models={[model("p1"), custom("custom:m1"), model("m-b", false)]}
        value="p1"
        onChange={change}
      />,
    );
    await openPicker();
    expect(screen.getByRole("option", { name: "p1" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /我的模型/ })).toBeNull();
    expect(screen.queryByText("m-b")).toBeNull();

    await chooseTab("自定义");
    const option = screen.getByRole("option", { name: /我的模型/ });
    expect(option).toHaveTextContent("不消耗积分");
    await userEvent.click(option);
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledWith("custom:m1");
  });

  it("上次选择自定义模型时默认打开自定义页", async () => {
    wrapper(<ModelPicker models={[model("p1"), custom("custom:m1")]} value="custom:m1" onChange={vi.fn()} />);
    await openPicker();
    expect(screen.getByRole("radio", { name: "自定义" })).toBeChecked();
    expect(screen.getByRole("option", { name: /我的模型/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "p1" })).toBeNull();
  });

  it("异步恢复自定义模型后打开面板停在自定义页", async () => {
    function Harness() {
      const [value, setValue] = useState("p1");
      return (
        <>
          <button type="button" onClick={() => setValue("custom:m1")}>恢复自定义模型</button>
          <ModelPicker models={[model("p1"), custom("custom:m1")]} value={value} onChange={() => {}} />
        </>
      );
    }
    wrapper(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "恢复自定义模型" }));
    await openPicker();
    expect(screen.getByRole("radio", { name: "自定义" })).toBeChecked();
  });

  it("组织空间不显示自定义页", async () => {
    wrapper(
      <ModelPicker
        models={[model("p1"), custom("custom:m1")]}
        value="p1"
        onChange={vi.fn()}
        space={{ id: "sp", name: "组织", owner_type: "organization", owner_id: "o1", allowed_model_ids: null }}
      />,
    );
    await openPicker();
    expect(screen.queryByRole("radio", { name: "自定义" })).toBeNull();
    expect(screen.queryByRole("option", { name: /我的模型/ })).toBeNull();
  });

  it("点击模型管理回调上层", async () => {
    const manage = vi.fn();
    wrapper(<ModelPicker models={[model("p1")]} value="p1" onChange={vi.fn()} onManage={manage} />);
    await openPicker();
    await userEvent.click(screen.getByRole("button", { name: "模型管理" }));
    expect(manage).toHaveBeenCalledTimes(1);
  });

  it("自定义页空态提供去添加入口", async () => {
    wrapper(<ModelPicker models={[model("p1")]} value="p1" onChange={vi.fn()} />);
    await openPicker();
    await chooseTab("自定义");
    expect(screen.getByText("还没有自定义模型")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "去添加" }));
    expect(await screen.findByText("设置模型页")).toBeInTheDocument();
  });

  it("加载中、空目录与目录不可达保持禁用态", () => {
    const { unmount } = wrapper(<ModelPicker models={[]} value={null} onChange={vi.fn()} loading />);
    expect(screen.getByRole("button", { name: "模型加载中…" })).toBeDisabled();
    unmount();

    const empty = wrapper(<ModelPicker models={[]} value={null} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "暂无可用模型" })).toHaveAttribute(
      "title",
      "平台尚未配置可用模型",
    );
    empty.unmount();

    wrapper(<ModelPicker models={[]} value={null} onChange={vi.fn()} catalogUnavailable />);
    expect(screen.getByRole("button", { name: "模型目录暂不可达" })).toHaveAttribute(
      "title",
      "模型目录暂不可达，请检查网络后重试",
    );
  });

  it("目录不可达时不展示模型面板", async () => {
    wrapper(<ModelPicker models={[model("p1")]} value="p1" onChange={vi.fn()} catalogUnavailable />);
    expect(screen.getByRole("button", { name: "模型目录暂不可达" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "模型" })).toBeNull();
    expect(screen.queryByText("p1")).toBeNull();
  });

  it("个人空间不套组织策略，组织空间按授权交集", () => {
    const models = [model("m-a"), model("m-b")];
    expect(applySpaceModelPolicy(models, undefined).map((row) => row.model_id)).toEqual(["m-a", "m-b"]);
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
    const row = custom("custom:m1");
    expect(applySpaceModelPolicy([row], {
      id: "sp", name: "组织", owner_type: "organization", owner_id: "o1", allowed_model_ids: null,
    })[0]).toMatchObject({
      is_available: false,
      unavailable_reason: "组织空间不可用自定义模型",
    });
    expect(applySpaceModelPolicy([row], {
      id: "sp", name: "个人", owner_type: "account",
    })[0].is_available).toBe(true);
  });

  it("默认模型重新校验目录与组织策略，不可用时回落首个可用模型", () => {
    const models = [model("m-a"), model("m-b", false), model("m-c")];
    expect(resolveComposerModel(models, "m-b", undefined)).toBe("m-a");
    expect(resolveComposerModel(models, "m-c", {
      id: "s", name: "组织", owner_type: "organization", owner_id: "org", allowed_model_ids: ["m-a"],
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

describe("ModelPicker 键盘语义（T12A/A4）", () => {
  it("触发器声明展开状态并支持 Escape 关闭", async () => {
    wrapper(<ModelPicker models={[model("p1")]} value="p1" onChange={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "模型" });
    expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });
});
