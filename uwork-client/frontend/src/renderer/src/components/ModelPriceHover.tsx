/**
 * 模型价格悬浮卡：模型选择器、偏好页与设置页同源展示（摘要＝相对消耗参考，详情＝平台价，不显示原价/系数/兑换比例）。
 * 详情保留四维平台价（积分/百万 token）、最低计费、思考模式输出价与阶梯/忙闲时段平台价；悬浮、点击和键盘均可打开。
 */

import { useId, useRef, useState } from "react";
import { Button, Collapse, Popover, Typography } from "antd";
import { queryErrorMessage } from "../copy/errors";
import { findModelPrice, formatPlatformPrice, formatReferenceMultiplier, hasPlatformPrice, usePricing } from "../pricing";

type PricingQuery = ReturnType<typeof usePricing>;

function MissingPrice({ testId }: { testId?: string }) {
  return (
    <span data-testid={testId}>
      <span className="price-value">价格未配置</span>
    </span>
  );
}

function PriceValueContent({ pricing, modelId, testId }: {
  pricing: PricingQuery;
  modelId: string;
  testId?: string;
}) {
  if (pricing.isPending) {
    return <span data-testid={testId} role="status">价格加载中</span>;
  }
  if (pricing.isError && pricing.data === undefined) {
    return <span data-testid={testId}>价格加载失败</span>;
  }
  const entry = findModelPrice(pricing.data, modelId);
  if (!hasPlatformPrice(entry)) {
    return <MissingPrice testId={testId} />;
  }
  const reference = formatReferenceMultiplier(entry.reference_multiplier);
  if (reference === null) {
    return <MissingPrice testId={testId} />;
  }
  const hasVariants = entry.tiers.length > 0
    || entry.time_bands.length > 0
    || entry.thinking_output_credits_per_mtok != null;
  return (
    <span data-testid={testId} className="uw-price-summary">
      <span className="price-value">{`${reference}×`}</span>
      {hasVariants && <span className="uw-price-tag">含阶梯/分时价</span>}
    </span>
  );
}

export function PriceValue({ modelId, testId }: { modelId: string; testId?: string }) {
  return <PriceValueContent pricing={usePricing()} modelId={modelId} testId={testId} />;
}

const WEEKDAY_LABELS: Record<number, string> = {
  1: "周一",
  2: "周二",
  3: "周三",
  4: "周四",
  5: "周五",
  6: "周六",
  7: "周日",
};

/** 平台价详情（相对消耗参考＋四维平台价＋最低费＋阶梯/忙闲时段平台价；悬浮卡与偏好页悬浮共用）。 */
function PriceDetailContent({ pricing, modelId }: { pricing: PricingQuery; modelId: string }) {
  if (pricing.isPending) {
    return <span role="status">价格加载中</span>;
  }
  if (pricing.isError && pricing.data === undefined) {
    return <span role="alert">价格加载失败：{queryErrorMessage(pricing.error)}</span>;
  }
  const entry = findModelPrice(pricing.data, modelId);
  if (!hasPlatformPrice(entry)) {
    return <Typography.Text type="secondary">价格未配置</Typography.Text>;
  }
  const reference = formatReferenceMultiplier(entry.reference_multiplier);
  return (
    <div className="uw-price-detail">
      <Typography.Paragraph>
        相对消耗参考 <strong>{reference !== null ? `${reference}×` : "价格未配置"}</strong>
      </Typography.Paragraph>
      <Typography.Paragraph className="uw-price-meta">仅供比较，实际按用量计费</Typography.Paragraph>
      <Typography.Paragraph>
        平台价 <strong>{formatPlatformPrice(entry.input_uncached_credits_per_mtok)}</strong> 积分/百万 token（输入）
      </Typography.Paragraph>
      <Typography.Paragraph className="uw-price-meta">
        输入（缓存未命中） {formatPlatformPrice(entry.input_uncached_credits_per_mtok)} / 输出 {formatPlatformPrice(entry.output_credits_per_mtok)} 积分/百万 token
      </Typography.Paragraph>
      <Typography.Paragraph className="uw-price-meta">
        缓存命中 {formatPlatformPrice(entry.cache_read_credits_per_mtok)} / 缓存写入 {formatPlatformPrice(entry.cache_write_credits_per_mtok)} 积分/百万 token
      </Typography.Paragraph>
      <Typography.Paragraph className="uw-price-meta">
        （最低费 {entry.min_charge_credits} 积分
        {entry.thinking_output_credits_per_mtok != null
          ? `；思考模式输出 ${formatPlatformPrice(entry.thinking_output_credits_per_mtok)} 积分/百万 token`
          : ""}）
      </Typography.Paragraph>
      {entry.tiers.length > 0 && (
        <Collapse
          destroyOnHidden
          size="small"
          items={[
            {
              key: "tiers",
              label: "阶梯价格",
              children: entry.tiers.map((tier) => (
                <Typography.Paragraph key={tier.up_to_input_tokens} className="uw-price-band">
                  {`输入长度上限 ${tier.up_to_input_tokens} tokens：输入 ${formatPlatformPrice(tier.input_uncached_credits_per_mtok)} / 输出 ${formatPlatformPrice(tier.output_credits_per_mtok)} 积分/百万 token`}
                </Typography.Paragraph>
              )),
            },
          ]}
        />
      )}
      {entry.time_bands.length > 0 && (
        <Collapse
          destroyOnHidden
          size="small"
          items={[
            {
              key: "bands",
              label: "忙闲时段价格（北京时间 UTC+8）",
              children: entry.time_bands.map((band) => (
                <Typography.Paragraph key={`${band.band_name}-${band.band_start}-${band.band_end}`} className="uw-price-band">
                  {`${band.band_name} ${band.band_start}–${band.band_end} ${
                    band.weekdays.length === 0
                      ? "每日"
                      : band.weekdays.map((day) => WEEKDAY_LABELS[day] ?? String(day)).join("、")
                  }：输入 ${formatPlatformPrice(band.input_uncached_credits_per_mtok)} / 输出 ${formatPlatformPrice(band.output_credits_per_mtok)} 积分/百万 token`}
                </Typography.Paragraph>
              )),
            },
          ]}
        />
      )}
    </div>
  );
}

export function PriceDetail({ modelId }: { modelId: string }) {
  return <PriceDetailContent pricing={usePricing()} modelId={modelId} />;
}

/** 悬浮卡：展示相对消耗参考摘要与平台价详情，受控 Popover 支持悬浮与点击，键盘可进入阶梯/时段折叠。 */
export function ModelPriceHover({ modelId, testId, ariaLabel = "查看模型价格详情", popupContainer }: {
  modelId: string;
  testId?: string;
  ariaLabel?: string;
  popupContainer?: () => HTMLElement;
}) {
  const [open, setOpen] = useState(false);
  const pricing = usePricing();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const contentId = useId();
  const closeAndRestoreFocus = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  if (pricing.isPending) {
    return <div ref={containerRef} className="uw-price-hover"><span role="status">价格加载中</span></div>;
  }
  if (pricing.isError && pricing.data === undefined) {
    return (
      <div ref={containerRef} className="uw-price-hover">
        <span role="alert">
          价格加载失败：{queryErrorMessage(pricing.error)}{" "}
          <Button size="small" autoInsertSpace={false} onClick={() => { void pricing.refetch(); }}>重试</Button>
        </span>
      </div>
    );
  }
  return (
    <div ref={containerRef} className="uw-price-hover">
      <Popover
        open={open}
        onOpenChange={setOpen}
        trigger={["hover", "click"]}
        placement="right"
        destroyOnHidden
        getPopupContainer={popupContainer ?? (() => containerRef.current ?? document.body)}
        content={
          <div
            id={contentId}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              closeAndRestoreFocus();
            }}
          >
            <PriceDetailContent pricing={pricing} modelId={modelId} />
          </div>
        }
      >
        <button
          ref={triggerRef}
          type="button"
          data-testid={testId ?? `price-hover-${modelId}`}
          className="uw-price-trigger"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-controls={contentId}
          onClick={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <PriceValueContent pricing={pricing} modelId={modelId} />
        </button>
      </Popover>
      {pricing.isError && (
        <Typography.Text type="warning" className="uw-block-note">当前为最近有效值</Typography.Text>
      )}
    </div>
  );
}
