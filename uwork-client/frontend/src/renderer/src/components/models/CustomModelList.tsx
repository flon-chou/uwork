import { EllipsisOutlined, PlusOutlined } from "@ant-design/icons";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Button, Dropdown, Modal, Switch, Typography } from "antd";
import { useState } from "react";
import type { CustomModelRow } from "../../api";
import { useAuthStore } from "../../authStore";
import { errorMessage } from "../../copy/errors";
import { useByokProviders, useCustomModels } from "../../queries/customModels";
import { accountKey } from "../../queries/keys";
import { SettingsQueryState } from "../settings/SettingsLayout";
import { CustomModelDialog } from "./CustomModelDialog";
import { ModelIcon } from "./ModelIcon";

const PROTOCOL_LABEL: Record<string, string> = {
  openai: "OpenAI 兼容",
  anthropic: "Anthropic",
  systemone: "System One",
};

export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

export function CustomModelList({ onAdd }: { onAdd: () => void }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const customModels = useCustomModels();
  const providers = useByokProviders();
  const [editing, setEditing] = useState<CustomModelRow | null>(null);
  const [deleting, setDeleting] = useState<CustomModelRow | null>(null);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: accountKey(accountId, "custom-models") });
    void queryClient.invalidateQueries({ queryKey: accountKey(accountId, "model-catalog") });
  };
  const setEnabled = useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) =>
      window.uwork.customModels.update({ id: input.id, patch: { enabled: input.enabled } }),
    onSuccess: (result) => {
      if (result.status === 200) invalidate();
      else message.error(errorMessage(result));
    },
    onError: () => message.error("启停失败，请重试"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => window.uwork.customModels.remove(id),
    onSuccess: (result) => {
      if (result.status === 204) {
        message.success("已删除自定义模型");
        invalidate();
      } else {
        message.error(errorMessage(result));
      }
    },
    onError: () => message.error("删除失败，请重试"),
  });
  const providerLabel = (id: string) =>
    providers.data?.find((item) => item.provider === id)?.label
      ?? (id === "custom" ? "自定义" : id);

  return (
    <>
      <div className="uw-model-filter">
        <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={onAdd}>添加模型</Button>
      </div>
      <SettingsQueryState
        query={customModels}
        empty={(rows) => rows.length === 0}
        emptyText="还没有自定义模型"
      >
        {(rows) => (
          <div className="uw-model-list" role="list">
            {rows.map((row) => (
              <div key={row.id} role="listitem" className="uw-model-row">
                <span className="uw-model-row-icon" aria-hidden="true">
                  <ModelIcon
                    iconUrl={providers.data?.find((item) => item.provider === row.provider)?.icon_url}
                    custom
                    size={24}
                  />
                </span>
                <div className="uw-model-row-main">
                  <span className="uw-model-row-name">{row.label}</span>
                  <Typography.Text type="secondary" ellipsis>
                    {providerLabel(row.provider)} · {PROTOCOL_LABEL[row.protocol] ?? row.protocol} · {hostOf(row.base_url)}
                  </Typography.Text>
                </div>
                <span className="uw-settings-muted">
                  {row.purpose === "embedding" ? "向量 · 本地档" : row.purpose === "decision" ? "决策" : "对话"}
                </span>
                <span className="uw-settings-muted">不消耗积分</span>
                <Switch
                  aria-label={`启用 ${row.label}`}
                  checked={row.enabled}
                  loading={setEnabled.isPending}
                  onChange={(enabled) => setEnabled.mutate({ id: row.id, enabled })}
                />
                <Dropdown
                  trigger={["click"]}
                  menu={{
                    items: [
                      { key: "edit", label: "编辑" },
                      { key: "remove", label: "删除", danger: true },
                    ],
                    onClick: ({ key }) => {
                      if (key === "edit") setEditing(row);
                      if (key === "remove") setDeleting(row);
                    },
                  }}
                >
                  <Button size="small" type="text" icon={<EllipsisOutlined />} aria-label={`操作 ${row.label}`} />
                </Dropdown>
              </div>
            ))}
          </div>
        )}
      </SettingsQueryState>
      <CustomModelDialog
        open={editing !== null}
        row={editing}
        onClose={() => setEditing(null)}
        onSaved={invalidate}
      />
      <Modal
        open={deleting !== null}
        title="删除自定义模型？"
        okText="删除"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ autoFocus: true }}
        confirmLoading={remove.isPending}
        mask={{ closable: !remove.isPending }}
        onOk={async () => {
          if (deleting === null) return;
          try {
            await remove.mutateAsync(deleting.id);
            setDeleting(null);
          } catch {
            return;
          }
        }}
        onCancel={() => setDeleting(null)}
        destroyOnHidden
      >
        删除后该模型将不可用。
      </Modal>
    </>
  );
}
