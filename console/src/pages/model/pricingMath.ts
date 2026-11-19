// 计价与倍率公式（真源=软件设计：§5.2.2 倍率物化、§5.2.3 偏差解释、§5.10 端到端算例；
// 本模块只做前端本地预览——阶段 2 裁定：无独立后端端点、不落审计）。

/** 基准结构单价（§5.2.2：输入:输出=3:1，缓存命中 0%，思考关闭）。 */
export function structurePrice(inputPerKtok: number, outputPerKtok: number): number {
  return (3 * inputPerKtok + outputPerKtok) / 4;
}

/** 倍率（§5.2.2 唯一口径：模型结构单价 ÷ 基准模型结构单价）。 */
export function ratio(inputPerKtok: number, outputPerKtok: number, baseStructure: number): number {
  return structurePrice(inputPerKtok, outputPerKtok) / baseStructure;
}

/** 倍率展示值（§5.10 算例：6.93 → 「6.9×」）。 */
export function ratioDisplay(value: number): string {
  return `${value.toFixed(1)}×`;
}

/** ceil4（§5.2.1：向上保留 4 位小数）。 */
export function ceil4(value: number): number {
  return Math.ceil(value * 10000) / 10000;
}

export interface RoundUsage {
  input_tokens: number;
  cache_read_tokens?: number;
  output_tokens: number;
  cache_write_tokens?: number;
}

export interface DimensionPrice {
  input_credits_per_ktok: number;
  output_credits_per_ktok: number;
  cache_read_credits_per_ktok: number;
  cache_write_credits_per_ktok: number;
}

/** 一轮精算（§5.10 算例公式：input_billable = input − cache_read；四维分项 ceil4）。 */
export function estimateRound(usage: RoundUsage, price: DimensionPrice): number {
  const cacheRead = usage.cache_read_tokens ?? 0;
  const inputBillable = Math.max(0, usage.input_tokens - cacheRead);
  const input = (inputBillable / 1000) * price.input_credits_per_ktok;
  const output = (usage.output_tokens / 1000) * price.output_credits_per_ktok;
  const cacheReadCost = (cacheRead / 1000) * price.cache_read_credits_per_ktok;
  const cacheWriteCost = ((usage.cache_write_tokens ?? 0) / 1000) * price.cache_write_credits_per_ktok;
  return ceil4(input + output + cacheReadCost + cacheWriteCost);
}

/** 基准模型结构单价常量（§5.10 通用设定：输入 0.21/输出 0.84 → 0.3675）。 */
export const BASE_STRUCTURE_PRICE = structurePrice(0.21, 0.84);
