import { useEffect, useRef, useState, type HTMLAttributes } from "react";
import { Alert, App, Button, Pagination, Select, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useQueryClient } from "@tanstack/react-query";
import type { OrderView, PersonalOrderView } from "../api";
import { authStore, useAuthStore } from "../authStore";
import { accountKey } from "../queries/keys";
import { useOrders, useOrderPoll } from "../queries/billing";
import { billingCycleLabel } from "../copy/labels";
import { errorMessage } from "../copy/errors";
import { formatDateTime } from "../format/datetime";
import { BILLING_PAGE_SIZES, orderStatusLabel } from "../billingFilters";
import { PaymentQrModal } from "./PaymentQrModal";
import { SettingsEmpty } from "./settings/SettingsLayout";

/** 本人个人购买记录（§5.14）：支持按原订单重取支付凭据继续支付（不新建订单）。 */
export function PurchaseOrdersTable() {
  const { message } = App.useApp();
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [status, setStatus] = useState("");
  const orders = useOrders({ page: page - 1, size, status });
  const queryClient = useQueryClient();
  const currentAccountId = useAuthStore((session) => session?.accountId ?? null);
  const [continuingId, setContinuingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [resumeOrder, setResumeOrder] = useState<OrderView | null>(null);
  const [resumeAccountId, setResumeAccountId] = useState<string | null>(null);
  const [resumePaid, setResumePaid] = useState(false);
  const settledRef = useRef<string | null>(null);
  const pollOrder = resumeAccountId === currentAccountId ? resumeOrder : null;
  const poll = useOrderPoll(pollOrder);

  useEffect(() => {
    if (resumeOrder === null || resumeAccountId === null || currentAccountId !== resumeAccountId) return;
    const state = poll.data?.status ?? resumeOrder.status;
    if (state === "created" || settledRef.current === resumeOrder.id) return;
    settledRef.current = resumeOrder.id;
    if (state === "paid") {
      setResumePaid(true);
      for (const key of [
        accountKey(resumeAccountId, "balance"),
        accountKey(resumeAccountId, "subscription"),
        accountKey(resumeAccountId, "ledger"),
        accountKey(resumeAccountId, "rounds"),
        accountKey(resumeAccountId, "orders"),
      ]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    }
  }, [poll.data, resumeOrder, resumeAccountId, currentAccountId, queryClient]);

  useEffect(() => {
    if (orders.data === undefined || orders.data.total <= 0) return;
    const lastPage = Math.max(1, Math.ceil(orders.data.total / size));
    if (page > lastPage) setPage(lastPage);
  }, [orders.data, page, size]);

  const continuePayment = async (order: PersonalOrderView) => {
    setContinuingId(order.id);
    setActionError(null);
    try {
      const bridge = window.uwork.billing.recreatePayment;
      if (bridge === undefined) {
        setActionError("继续支付通道不可用");
        return;
      }
      const result = await bridge(order.id);
      if (result.status !== 200) {
        setActionError(errorMessage(result));
        return;
      }
      settledRef.current = null;
      setResumePaid(false);
      setResumeOrder(result.body as unknown as OrderView);
      setResumeAccountId(authStore.get()?.accountId ?? null);
    } catch {
      setActionError("继续支付失败，请稍后重试");
    } finally {
      setContinuingId(null);
    }
  };

  const columns: ColumnsType<PersonalOrderView> = [
    { title: "下单时间", dataIndex: "created_at", key: "created_at", width: 170, render: (value: string) => formatDateTime(value) },
    { title: "套餐", dataIndex: "plan_name", key: "plan_name" },
    { title: "周期", dataIndex: "billing_cycle", key: "billing_cycle", render: (value: string) => billingCycleLabel(value) },
    {
      title: "金额",
      key: "amount",
      render: (_: unknown, item: PersonalOrderView) => `${item.currency} ${Number(item.amount).toFixed(2)}`,
    },
    {
      title: "状态",
      dataIndex: "status",
      key: "status",
      render: (value: string) => <Tag color={value === "paid" ? "success" : value === "created" ? "processing" : value === "payment_conflict" ? "error" : "default"}>{orderStatusLabel(value)}</Tag>,
    },
    { title: "支付时间", dataIndex: "paid_at", key: "paid_at", render: (value: string | null) => value === null ? "—" : formatDateTime(value) },
    {
      title: "说明",
      dataIndex: "conflict_reason",
      key: "conflict_reason",
      render: (value: string | null) => value === null || value === "" ? "—" : value,
    },
    {
      title: "操作",
      key: "action",
      render: (_: unknown, item: PersonalOrderView) => item.status === "created"
        ? (
          <Button size="small" type="primary" loading={continuingId === item.id}
            onClick={() => void continuePayment(item)}>继续支付</Button>
        )
        : <Typography.Text type="secondary">—</Typography.Text>,
    },
  ];

  return (
    <div data-testid="purchase-orders">
      <div className="uw-billing-filters" role="search" aria-label="购买记录筛选">
        <Select
          aria-label="订单状态筛选"
          value={status}
          className="uw-billing-filter-select"
          options={[
            { value: "", label: "全部状态" },
            { value: "created", label: "待支付" },
            { value: "paid", label: "已支付" },
            { value: "closed", label: "已关闭" },
            { value: "payment_conflict", label: "支付冲突待处理" },
          ]}
          onChange={(value) => { setStatus(value); setPage(1); }}
        />
      </div>
      {orders.isError && (
        <Alert type="error" showIcon title="购买记录读取失败"
          action={<Button onClick={() => void orders.refetch()}>重试</Button>} />
      )}
      {actionError !== null && (
        <Alert data-testid="continue-payment-error" type="error" showIcon title="继续支付失败" description={actionError} />
      )}
      <Table
        loading={orders.isLoading}
        size="small"
        rowKey={(item) => item.id}
        columns={columns}
        dataSource={orders.isError ? [] : (orders.data?.items ?? [])}
        pagination={false}
        onRow={(item) => ({ "data-testid": `order-row-${item.id}` }) as HTMLAttributes<HTMLElement>}
      />
      {!orders.isLoading && !orders.isError && (orders.data?.items.length ?? 0) === 0 && (
        <SettingsEmpty>暂无购买记录</SettingsEmpty>
      )}
      <Pagination
        current={orders.data?.page !== undefined ? orders.data.page + 1 : page}
        pageSize={orders.data?.size ?? size}
        total={orders.data?.total ?? 0}
        size="small"
        showSizeChanger
        pageSizeOptions={BILLING_PAGE_SIZES.map(String)}
        onChange={(nextPage, nextSize) => { setPage(nextPage); setSize(nextSize); }}
      />
      <PaymentQrModal
        order={resumeOrder}
        paid={resumePaid}
        status={poll.data?.status}
        error={poll.isError && pollOrder !== null}
        onClose={() => {
          if (!resumePaid) message.info("订单保留，可稍后在购买记录中继续支付");
          setResumeOrder(null);
          setResumeAccountId(null);
          setResumePaid(false);
        }}
      />
    </div>
  );
}
