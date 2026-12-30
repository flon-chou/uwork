import { Button, Pagination, Tag, Typography } from "antd";
import type { ReactNode } from "react";
import { DatePickerField } from "./ui/DateTimePicker";
import { ceilCredits } from "../api";
import { BILLING_PAGE_SIZES, roundPrecisionLabel } from "../billingFilters";

/** 计费页共用列表部件：筛选栏、精度标签、积分数值与表尾分页（用量/积分记录/购买记录同口径）。 */

export function BillingFilterBar({
  ariaLabel,
  from,
  to,
  fromLabel = "开始日期",
  toLabel = "结束日期",
  fromAriaLabel = fromLabel,
  toAriaLabel = toLabel,
  onFromChange,
  onToChange,
  onClear,
  children,
}: {
  ariaLabel: string;
  from: string | null;
  to: string | null;
  fromLabel?: string;
  toLabel?: string;
  fromAriaLabel?: string;
  toAriaLabel?: string;
  onFromChange: (value: string | null) => void;
  onToChange: (value: string | null) => void;
  onClear: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="uw-billing-filters" role="search" aria-label={ariaLabel}>
      <span className="uw-billing-field">
        <span>{fromLabel}</span>
        <DatePickerField
          label={fromAriaLabel}
          className="uw-billing-date"
          value={from ?? ""}
          onChange={(next) => onFromChange(next === "" ? null : next)}
        />
      </span>
      <span className="uw-billing-field">
        <span>{toLabel}</span>
        <DatePickerField
          label={toAriaLabel}
          className="uw-billing-date"
          value={to ?? ""}
          onChange={(next) => onToChange(next === "" ? null : next)}
        />
      </span>
      {children}
      <Button onClick={onClear}>清除筛选</Button>
    </div>
  );
}

export function BillingPrecisionTag({ precision }: { precision: string }) {
  const color = precision === "estimated" || precision === "mixed" ? "processing" : undefined;
  return <Tag color={color}>{roundPrecisionLabel(precision)}</Tag>;
}

export function BillingCredit({ value }: { value: string | number }) {
  return <span className="uw-billing-number">{ceilCredits(value)}</span>;
}

export function BillingTableFooter({
  note,
  current,
  pageSize,
  total,
  onChange,
}: {
  note?: ReactNode;
  current: number;
  pageSize: number;
  total: number;
  onChange: (page: number, size: number) => void;
}) {
  return (
    <div className="uw-billing-table-footer">
      {note !== undefined && (
        <Typography.Text type="secondary" className="uw-billing-table-note">{note}</Typography.Text>
      )}
      <div className="uw-billing-pagination">
        <Pagination
          current={current}
          pageSize={pageSize}
          total={total}
          size="small"
          showSizeChanger
          showTotal={(count) => `共 ${count} 条`}
          pageSizeOptions={BILLING_PAGE_SIZES.map(String)}
          onChange={onChange}
        />
      </div>
    </div>
  );
}
