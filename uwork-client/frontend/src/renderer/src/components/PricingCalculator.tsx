/**
 * 精算器（T-d05；§5.2.3 价格表帮助文案入口）：输入预估 token 结构
 * （输入/输出/缓存读/缓存写），按所选模型四维单价直接算积分——仅供预算展示，
 * 不作预扣或计费依据。结果展示层整数积分向上取整（§5.2.1）。
 */

import { InputNumber, Select, Space, Typography } from "antd";
import { useMemo, useState } from "react";
import type { ModelPriceView } from "../api";

interface TokenInputs {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

/** 四维单价直算（未取整积分值；测试导出）。 */
export function estimateCredits(entry: ModelPriceView, tokens: TokenInputs): number {
  const toK = (v: number | null) => (v ?? 0) / 1000;
  return (
    toK(tokens.input) * Number(entry.input_credits_per_ktok) +
    toK(tokens.output) * Number(entry.output_credits_per_ktok) +
    toK(tokens.cacheRead) * Number(entry.cache_read_credits_per_ktok) +
    toK(tokens.cacheWrite) * Number(entry.cache_write_credits_per_ktok)
  );
}

export function PricingCalculator({ models }: { models: ModelPriceView[] }) {
  const [modelId, setModelId] = useState<string | null>(models[0]?.model_id ?? null);
  const [tokens, setTokens] = useState<TokenInputs>({
    input: null,
    output: null,
    cacheRead: null,
    cacheWrite: null,
  });
  const entry = models.find((m) => m.model_id === modelId) ?? null;
  const raw = useMemo(
    () => (entry === null ? 0 : estimateCredits(entry, tokens)),
    [entry, tokens],
  );
  const ceil = Math.ceil(raw);
  return (
    <Space orientation="vertical" className="uw-stack" data-testid="pricing-calculator">
      <Select
        aria-label="模型"
        value={modelId ?? undefined}
        onChange={setModelId}
        options={models.map((m) => ({ value: m.model_id, label: m.model_id }))}
        className="uw-calculator-model"
      />
      <Space wrap>
        <InputNumber
          aria-label="输入 token"
          min={0}
          value={tokens.input}
          onChange={(v) => setTokens((prev) => ({ ...prev, input: v }))}
          placeholder="输入 token"
        />
        <InputNumber
          aria-label="输出 token"
          min={0}
          value={tokens.output}
          onChange={(v) => setTokens((prev) => ({ ...prev, output: v }))}
          placeholder="输出 token"
        />
        <InputNumber
          aria-label="缓存读 token"
          min={0}
          value={tokens.cacheRead}
          onChange={(v) => setTokens((prev) => ({ ...prev, cacheRead: v }))}
          placeholder="缓存读 token"
        />
        <InputNumber
          aria-label="缓存写 token"
          min={0}
          value={tokens.cacheWrite}
          onChange={(v) => setTokens((prev) => ({ ...prev, cacheWrite: v }))}
          placeholder="缓存写 token"
        />
      </Space>
      <Typography.Paragraph>
        预估消耗约{" "}
        <strong data-testid="calc-result">{Number.isFinite(raw) && raw > 0 ? ceil : 0}</strong>{" "}
        积分（仅供预算展示；实际按真实用量计费）
      </Typography.Paragraph>
    </Space>
  );
}
