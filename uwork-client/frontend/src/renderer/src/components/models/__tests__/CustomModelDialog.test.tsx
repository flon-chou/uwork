// 自定义模型编辑弹窗错误文案：主文案走产品文案，原始技术详情只进可展开区域且不进 toast。

import { App as AntdApp } from "antd";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CustomModelRow } from "../../../api";
import { CustomModelDialog } from "../CustomModelDialog";

const row: CustomModelRow = {
  model_id: "byok:m1",
  id: "m1",
  label: "我的模型",
  provider: "custom",
  protocol: "openai",
  base_url: "https://api.example.com/v1",
  upstream_model: "upstream-model",
  context_size: 128000,
  supports_thinking: false,
  purpose: "chat",
  dimensions: null,
  enabled: true,
  credential_id: "cred-m1",
  credential_type: "uwork_byok_credential",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CustomModelDialog 错误文案", () => {
  it("更新失败主文案用产品文案，原始技术详情仅折叠展示且不出现在 toast", async () => {
    const update = vi.fn(async () => ({
      status: 422,
      body: { detail: { code: "CUSTOM_MODEL_PURPOSE_INVALID", message: "向量用途模型必须提供正整数维度" } },
    }));
    vi.stubGlobal("uwork", { customModels: { update } });
    render(
      <AntdApp>
        <CustomModelDialog open row={row} onClose={() => {}} onSaved={() => {}} />
      </AntdApp>,
    );

    await userEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect((await screen.findAllByText("模型用途或向量维度不符合要求。")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/向量用途模型必须提供正整数维度/)).toBeNull();
    await userEvent.click(screen.getByText("技术详情"));
    expect(await screen.findByText("向量用途模型必须提供正整数维度")).toBeInTheDocument();
  });

  it("决策用途模型编辑仅允许改显示名称，不出现上下文窗口/思考/维度控件", async () => {
    const update = vi.fn(async () => ({ status: 200, body: {} }));
    vi.stubGlobal("uwork", { customModels: { update } });
    const decisionRow: CustomModelRow = {
      ...row,
      id: "d1",
      model_id: "byok:d1",
      purpose: "decision",
      protocol: "systemone",
      base_url: "https://decision.intra.example/systemone",
      upstream_model: "decision-model",
      context_size: 8192,
      credential_type: "uwork_byok_systemone_credential",
    };
    render(
      <AntdApp>
        <CustomModelDialog open row={decisionRow} onClose={() => {}} onSaved={() => {}} />
      </AntdApp>,
    );
    expect(screen.queryByLabelText("上下文窗口（tokens）")).toBeNull();
    expect(screen.queryByLabelText("支持思考")).toBeNull();
    expect(screen.queryByLabelText("向量维度")).toBeNull();
    const label = screen.getByLabelText("显示名称");
    await userEvent.clear(label);
    await userEvent.type(label, "内网决策");
    await userEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ id: "d1", patch: { label: "内网决策" } }));
  });
});
