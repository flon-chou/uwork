/**
 * 模型倍率悬浮卡（T-d05 三处之一：模型选择器每行悬浮「6.9×」＋四维明细卡，§5.7 展示位置①）。
 * 数据经 usePricing 单源（三处同值）；Chat 页模型选择器（泳道 a T-a07）与本组件挂接。
 * 倍率详情＝四维单价＋分时价（折叠默认收起、收起不渲染；无规则不显示时段条目）。
 */

import { Collapse, Popover, Typography } from "antd";
import { findModelPrice, formatRatio, usePricing } from "../pricing";

export function RatioValue({ modelId, testId }: { modelId: string; testId?: string }) {
  const { data } = usePricing();
  const entry = findModelPrice(data, modelId);
  return (
    <span data-testid={testId}>
      <span className="ratio-value">{formatRatio(entry?.ratio ?? null)}</span>
    </span>
  );
}

/** 倍率详情（四维单价＋分时折叠；悬浮卡与偏好页悬浮共用）。 */
export function RatioDetail({ modelId }: { modelId: string }) {
  const { data } = usePricing();
  const entry = findModelPrice(data, modelId);
  if (entry === null) {
    return <Typography.Text type="secondary">未知</Typography.Text>;
  }
  return (
    <div style={{ minWidth: 220 }}>
      <Typography.Paragraph style={{ marginBottom: 4 }}>
        倍率 <strong>{formatRatio(entry.ratio)}</strong>（基准结构 输入:输出=3:1）
      </Typography.Paragraph>
      <Typography.Paragraph style={{ marginBottom: 4, fontSize: 12 }}>
        输入 {entry.input_credits_per_ktok} / 输出 {entry.output_credits_per_ktok}
      </Typography.Paragraph>
      <Typography.Paragraph style={{ marginBottom: 4, fontSize: 12 }}>
        缓存读 {entry.cache_read_credits_per_ktok} / 缓存写 {entry.cache_write_credits_per_ktok}
      </Typography.Paragraph>
      <Typography.Paragraph style={{ marginBottom: 8, fontSize: 12 }}>
        （积分/千 token；最低费 {entry.min_charge_credits}）
      </Typography.Paragraph>
      {entry.time_bands.length > 0 && (
        <Collapse
          destroyInactivePanel
          size="small"
          items={[
            {
              key: "bands",
              label: "分时价格",
              children: entry.time_bands.map((band) => (
                <Typography.Paragraph key={band.id} style={{ fontSize: 12, marginBottom: 2 }}>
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

/** 悬浮卡：悬浮展示倍率值，Popover 展开详情（挂接点＝Chat 页模型选择器行）。 */
export function ModelRatioHover({ modelId }: { modelId: string }) {
  return (
    <Popover content={<RatioDetail modelId={modelId} />} trigger="hover" placement="right">
      <span data-testid={`ratio-hover-${modelId}`} style={{ cursor: "help" }}>
        <RatioValue modelId={modelId} />
      </span>
    </Popover>
  );
}
