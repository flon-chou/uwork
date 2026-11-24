/**
 * 计费页价格表（T-d05 三处之三，§5.7 展示位置③）：全模型四维单价＋倍率＋分时规则
 * ＋精算器入口＋upcoming 公告条（未来生效版本新旧四维价对照，Q-8 公告半边）。
 * 数据经 usePricing 单源（三处同值）；缺失「未知」禁假值。
 */

import { Alert, Table, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { ModelPriceView } from "../api";
import { formatRatio, usePricing } from "../pricing";

function formatDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function PricingAnnounce() {
  const { data } = usePricing();
  if (data === null || data === undefined || (data.upcoming?.length ?? 0) === 0) return null;
  return (
    <Alert
      data-testid="pricing-announce"
      type="info"
      showIcon
      message="价格变更公告"
      description={
        <div>
          {data.upcoming?.map((item) => (
            <Typography.Paragraph key={`${item.model_id}-${item.rate_version}`} style={{ marginBottom: 2 }}>
              {item.model_id}：{formatDate(item.effective_from)} 起 输入{" "}
              {item.old_price.input_credits_per_ktok} → {item.new_price.input_credits_per_ktok}、
              输出 {item.old_price.output_credits_per_ktok} → {item.new_price.output_credits_per_ktok}、
              缓存读 {item.old_price.cache_read_credits_per_ktok} →{" "}
              {item.new_price.cache_read_credits_per_ktok}、缓存写{" "}
              {item.old_price.cache_write_credits_per_ktok} → {item.new_price.cache_write_credits_per_ktok}
              （积分/千 token；历史批次不追溯）
            </Typography.Paragraph>
          ))}
        </div>
      }
    />
  );
}

const COLUMNS: ColumnsType<ModelPriceView> = [
  {
    title: "模型",
    dataIndex: "model_id",
    key: "model_id",
    render: (modelId: string) => modelId,
  },
  {
    title: "倍率",
    dataIndex: "ratio",
    key: "ratio",
    render: (_: unknown, record: ModelPriceView) => (
      <span data-testid={`price-row-${record.model_id}`}>
        <span className="ratio-value">{formatRatio(record.ratio)}</span>
      </span>
    ),
  },
  {
    title: "输入",
    dataIndex: "input_credits_per_ktok",
    key: "input",
  },
  {
    title: "输出",
    dataIndex: "output_credits_per_ktok",
    key: "output",
  },
  {
    title: "缓存读",
    dataIndex: "cache_read_credits_per_ktok",
    key: "cache_read",
  },
  {
    title: "缓存写",
    dataIndex: "cache_write_credits_per_ktok",
    key: "cache_write",
  },
  {
    title: "分时规则",
    dataIndex: "time_bands",
    key: "time_bands",
    render: (bands: ModelPriceView["time_bands"]) =>
      bands.length === 0 ? "—" : `${bands.length} 条（悬浮模型行查看）`,
  },
];

export function PricingTable() {
  const { data, isLoading } = usePricing();
  return (
    <div>
      <PricingAnnounce />
      <Table
        style={{ marginTop: 12 }}
        loading={isLoading}
        rowKey="model_id"
        columns={COLUMNS}
        dataSource={data?.models ?? []}
        pagination={false}
        size="small"
        expandable={{
          expandedRowRender: (record) =>
            record.time_bands.length === 0 ? (
              <Typography.Text type="secondary">无分时规则</Typography.Text>
            ) : (
              record.time_bands.map((band) => (
                <Typography.Paragraph key={band.id} style={{ marginBottom: 2 }}>
                  {band.band_start}–{band.band_end}{" "}
                  {band.pricing_mode === "multiplier"
                    ? `${Math.round((band.multiplier ?? 0) * 10)} 折`
                    : `输入 ${band.input_credits_per_ktok} / 输出 ${band.output_credits_per_ktok}`}
                </Typography.Paragraph>
              ))
            ),
        }}
        footer={() => (
          <Typography.Text type="secondary">
            单位：积分/千 token；倍率＝基准结构（输入:输出=3:1、缓存命中 0%、思考关闭）相对{" "}
            {data?.base_model_id ?? "基准模型"} 的系数；最低费按模型单列。
          </Typography.Text>
        )}
      />
    </div>
  );
}
