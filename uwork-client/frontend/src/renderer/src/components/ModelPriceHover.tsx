/**
 * 模型相对消耗参考悬浮卡：模型选择器与「设置 → 模型」页同源展示（只显示模型名、相对消耗参考与比较说明，不展开平台价明细）。
 */

import { useId, useRef, useState } from "react";
import { Button, Popover, Typography } from "antd";
import { queryErrorMessage } from "../copy/errors";
import { findModelPrice, formatReferenceMultiplier, hasPlatformPrice, usePricing } from "../pricing";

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
  return (
    <span data-testid={testId} className="uw-price-summary">
      <span className="price-value">{`${reference}×`}</span>
    </span>
  );
}

/** 相对消耗参考卡片（模型名＋比较值＋「仅供比较，实际按用量计费」；不展开四维平台价与计费形态明细）。 */
function PriceDetailContent({ pricing, modelId, modelName }: {
  pricing: PricingQuery;
  modelId: string;
  modelName?: string;
}) {
  if (pricing.isPending) {
    return <span role="status">价格加载中</span>;
  }
  if (pricing.isError && pricing.data === undefined) {
    return <span role="alert">价格加载失败：{queryErrorMessage(pricing.error)}</span>;
  }
  const entry = findModelPrice(pricing.data, modelId);
  const title = modelName === undefined || modelName === ""
    ? null
    : <div className="uw-price-title">{modelName}</div>;
  if (!hasPlatformPrice(entry)) {
    return (
      <div className="uw-price-detail">
        {title}
        <span className="price-value">价格未配置</span>
      </div>
    );
  }
  const reference = formatReferenceMultiplier(entry.reference_multiplier);
  return (
    <div className="uw-price-detail">
      {title}
      <div className="uw-price-reference">
        <span>相对消耗参考</span>
        <strong>{reference !== null ? `${reference}×` : "价格未配置"}</strong>
      </div>
      {reference !== null && <div className="uw-price-note">仅供比较，实际按用量计费</div>}
    </div>
  );
}

export function PriceDetail({ modelId, modelName }: { modelId: string; modelName?: string }) {
  return <PriceDetailContent pricing={usePricing()} modelId={modelId} modelName={modelName} />;
}

/** 悬浮卡：展示相对消耗参考摘要与精简卡片，受控 Popover 支持悬浮与点击，键盘可打开并 Escape 关闭。 */
export function ModelPriceHover({ modelId, modelName, testId, ariaLabel = "查看模型价格详情", popupContainer }: {
  modelId: string;
  modelName?: string;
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
            <PriceDetailContent pricing={pricing} modelId={modelId} modelName={modelName} />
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
