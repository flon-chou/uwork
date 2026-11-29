// 计价与参考价公式（真源=模型价格展示与显示名简化设计 §3/§6.1）。

/** 参考结构单价（输入:输出=3:1，无缓存命中、无分时规则）。 */
export function structurePrice(inputPerKtok: number, outputPerKtok: number): number {
  return (3 * inputPerKtok + outputPerKtok) / 4;
}

/** 参考结构单价展示（§3.2：最多四位小数，末尾零可省略）。 */
export function referencePriceDisplay(value: number): string {
  return `${Number(value.toFixed(4))} 积分/千 token`;
}

/** 向上保留四位小数。 */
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

/** 一轮精算（输入扣除缓存读取，四维分项向上保留四位小数）。 */
export function estimateRound(usage: RoundUsage, price: DimensionPrice): number {
  const cacheRead = usage.cache_read_tokens ?? 0;
  const inputBillable = Math.max(0, usage.input_tokens - cacheRead);
  const input = (inputBillable / 1000) * price.input_credits_per_ktok;
  const output = (usage.output_tokens / 1000) * price.output_credits_per_ktok;
  const cacheReadCost = (cacheRead / 1000) * price.cache_read_credits_per_ktok;
  const cacheWriteCost = ((usage.cache_write_tokens ?? 0) / 1000) * price.cache_write_credits_per_ktok;
  return ceil4(input + output + cacheReadCost + cacheWriteCost);
}
