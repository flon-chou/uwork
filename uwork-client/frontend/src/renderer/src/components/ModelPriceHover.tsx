/**
 * 模型参考价悬浮卡：模型选择器与偏好页同源展示参考结构单价。
 * 详情保留四维单价、最低计费与可选分时规则；悬浮和键盘聚焦均可打开。
 */

import { Collapse, Popover, Typography } from "antd";
import { findModelPrice, formatReferencePrice, usePricing } from "../pricing";

export function PriceValue({ modelId, testId }: { modelId: string; testId?: string }) {
  const { data } = usePricing();
  const entry = findModelPrice(data, modelId);
  return (
    <span data-testid={testId}>
      <span className="price-value">
        {entry === null ? "价格未配置" : formatReferencePrice(entry.reference_price_credits_per_ktok)}
      </span>
    </span>
  );
}

/** 参考价详情（四维单价＋分时折叠；悬浮卡与偏好页悬浮共用）。 */
export function PriceDetail({ modelId }: { modelId: string }) {
  const { data } = usePricing();
  const entry = findModelPrice(data, modelId);
  if (entry === null) {
    return <Typography.Text type="secondary">价格未配置</Typography.Text>;
  }
  return (
    <div className="uw-ratio-detail">
      <Typography.Paragraph>
        参考结构单价 <strong>{formatReferencePrice(entry.reference_price_credits_per_ktok)}</strong> 积分/千 token
      </Typography.Paragraph>
      <Typography.Paragraph className="uw-ratio-meta">
        输入 {entry.input_credits_per_ktok} / 输出 {entry.output_credits_per_ktok}
      </Typography.Paragraph>
      <Typography.Paragraph className="uw-ratio-meta">
        缓存读 {entry.cache_read_credits_per_ktok} / 缓存写 {entry.cache_write_credits_per_ktok}
      </Typography.Paragraph>
      <Typography.Paragraph className="uw-ratio-meta">
        （积分/千 token；最低费 {entry.min_charge_credits}）
      </Typography.Paragraph>
      {entry.time_bands.length > 0 && (
        <Collapse
          destroyOnHidden
          size="small"
          items={[
            {
              key: "bands",
              label: "分时价格",
              children: entry.time_bands.map((band) => (
                <Typography.Paragraph key={band.id} className="uw-price-band">
                  {band.band_start}–{band.band_end}{" "}
                  {band.pricing_mode === "multiplier"
                    ? `${Math.round((band.multiplier ?? 0) * 10)} 折`
                    : `输入 ${band.input_credits_per_ktok} / 输出 ${band.output_credits_per_ktok}`}
                </Typography.Paragraph>
              )),
            },
          ]}
        />
      )}
    </div>
  );
}

/** 悬浮卡：展示参考价，Popover 展开详情；触发器可通过键盘聚焦。 */
export function ModelPriceHover({ modelId, testId }: { modelId: string; testId?: string }) {
  return (
    <Popover content={<PriceDetail modelId={modelId} />} trigger={["hover", "focus"]} placement="right">
      <span
        data-testid={testId ?? `price-hover-${modelId}`}
        className="uw-ratio-trigger"
        tabIndex={0}
        aria-label="查看模型价格详情"
      >
        <PriceValue modelId={modelId} />
      </span>
    </Popover>
  );
}
