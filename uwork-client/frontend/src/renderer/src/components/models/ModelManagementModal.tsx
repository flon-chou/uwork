import { useMemo, useState } from "react";
import { Alert, Button, Modal, Segmented, Space, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { CustomModelRow, ModelRow, OverrideEntry } from "../../api";
import { useCustomModels } from "../../queries/customModels";
import { useModelCatalog, useModelPreferences } from "../../queries/settings";
import { DisplayCell, LevelCell, ThinkingCell, WindowCell } from "./PreferenceCells";

type ModelTab = "platform" | "custom";

const PROTOCOL_LABEL: Record<string, string> = {
  openai: "OpenAI 兼容",
  anthropic: "Anthropic",
};

function baseValue(row: ModelRow): OverrideEntry {
  return {
    thinking: row.supports_thinking ? row.thinking_forced || row.default_level !== "off" : false,
    level: row.supports_thinking ? row.default_level : "off",
    display: row.supports_thinking,
    window_tokens: row.slider_bounds ? Math.round(row.default_window_ratio * (row.context_size ?? 0)) : undefined,
  };
}

export function toModelRow(custom: CustomModelRow): ModelRow {
  const lower = Math.ceil(Math.max(0.3 * custom.context_size, 8192));
  const upper = Math.floor(0.9 * custom.context_size);
  return {
    model_id: custom.model_id,
    model_class: "",
    label: custom.label,
    status: "active",
    context_size: custom.context_size,
    output_size: null,
    supports_thinking: custom.supports_thinking,
    thinking_forced: false,
    budget_only: false,
    is_available: custom.enabled,
    unavailable_reason: custom.enabled ? null : "已停用",
    display_group: "自定义",
    sort_order: 0,
    default_level: "medium",
    default_window_ratio: 0.5,
    level_map: {},
    thinking_ineffective_risk: false,
    price: null,
    slider_bounds: lower <= upper ? [lower, upper] : null,
    level_labels: {},
    has_official_card: false,
    source: "custom",
    credential_id: custom.credential_id,
    credential_type: custom.credential_type,
    upstream_model: custom.upstream_model,
  };
}

export function ModelManagementModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const catalog = useModelCatalog();
  const preferences = useModelPreferences();
  const customModels = useCustomModels();
  const [tab, setTab] = useState<ModelTab>("platform");
  const [edits, setEdits] = useState<Record<string, OverrideEntry>>({});
  const [resets, setResets] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const prefs = preferences.data;
  const models = useMemo(() => tab === "platform"
    ? (catalog.data?.models ?? []).filter((row) => row.source !== "custom")
    : (customModels.data ?? []).filter((row) => row.enabled).map(toModelRow),
  [tab, catalog.data, customModels.data]);

  const valueOf = (row: ModelRow): OverrideEntry => {
    const base = baseValue(row);
    if (resets.has(row.model_id)) return base;
    return { ...base, ...(prefs?.overrides?.[row.model_id] ?? {}), ...(edits[row.model_id] ?? {}) };
  };
  const dirty = (modelId: string) =>
    edits[modelId] !== undefined || resets.has(modelId) || prefs?.overrides?.[modelId] !== undefined;
  const invalidRows = models.filter((row) => {
    if (!row.is_available) return false;
    const value = valueOf(row);
    return Boolean(value.thinking && (
      !row.supports_thinking
      || (edits[row.model_id] !== undefined && (!value.level || value.level === "off"))
    ));
  });
  const applyEdit = (modelId: string, patch: OverrideEntry) => {
    setResets((previous) => {
      const next = new Set(previous);
      next.delete(modelId);
      return next;
    });
    setEdits((previous) => ({
      ...previous,
      [modelId]: { ...(previous[modelId] ?? {}), ...patch },
    }));
  };
  const resetModel = (modelId: string) => {
    setEdits((previous) => {
      const next = { ...previous };
      delete next[modelId];
      return next;
    });
    setResets((previous) => {
      const next = new Set(previous);
      if (prefs?.overrides?.[modelId] !== undefined) next.add(modelId);
      else next.delete(modelId);
      return next;
    });
  };
  const save = async () => {
    if (prefs === undefined) return;
    if (window.uwork.settings.savePreferences === undefined) {
      message.error("模型偏好通道不可用");
      return;
    }
    setSaving(true);
    try {
      const overrides: Record<string, OverrideEntry> = { ...(prefs.overrides ?? {}) };
      for (const modelId of resets) delete overrides[modelId];
      Object.assign(overrides, edits);
      const result = await window.uwork.settings.savePreferences({ defaults: prefs.defaults, overrides });
      if (result.status !== 200) {
        message.error("保存失败，请稍后重试");
        return;
      }
      setEdits({});
      setResets(new Set());
      await preferences.refetch();
      message.success("已保存，下一轮生效");
      onClose();
    } catch {
      message.error("保存失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  };

  const columns: ColumnsType<ModelRow> = [
    {
      title: "模型名称",
      dataIndex: "label",
      render: (_: unknown, row) => (
        <Space size={4}>
          <span>{row.label}</span>
          {row.source === "custom" && (
            <Tag>
              {PROTOCOL_LABEL[(customModels.data ?? []).find((item) => item.model_id === row.model_id)?.protocol ?? ""] ?? "自定义"}
            </Tag>
          )}
          {dirty(row.model_id) && (
            <Button size="small" type="link" onClick={() => resetModel(row.model_id)}>恢复默认</Button>
          )}
        </Space>
      ),
    },
    { title: "思考", key: "thinking", render: (_: unknown, row) => (
      <ThinkingCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} />
    ) },
    { title: "思考强度", key: "level", render: (_: unknown, row) => (
      <LevelCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} />
    ) },
    { title: "显示状态", key: "display", render: (_: unknown, row) => (
      <DisplayCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} />
    ) },
    { title: "上下文窗口", key: "window", render: (_: unknown, row) => (
      <WindowCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} />
    ) },
  ];
  const loading = catalog.isPending || preferences.isPending || (tab === "custom" && customModels.isPending);
  const queryError = tab === "custom" ? customModels.error : catalog.error ?? preferences.error;
  const saveDisabled = (Object.keys(edits).length === 0 && resets.size === 0) || invalidRows.length > 0;

  return (
    <Modal
      open={open}
      width={960}
      onCancel={onClose}
      footer={null}
      destroyOnHidden
      title={(
        <Segmented
          aria-label="模型来源"
          value={tab}
          onChange={(next) => setTab(next as ModelTab)}
          options={[
            { label: "默认", value: "platform" },
            { label: "自定义", value: "custom" },
          ]}
        />
      )}
    >
      {queryError !== null && <Alert type="error" showIcon title={queryError.message} />}
      <div className="uw-model-table-wrap" role="region" aria-label="模型偏好表" tabIndex={0}>
        <Table<ModelRow>
          rowKey="model_id"
          size="small"
          columns={columns}
          dataSource={models}
          loading={loading}
          pagination={false}
          scroll={{ x: 860 }}
          onRow={(row) => ({ "aria-disabled": !row.is_available })}
        />
      </div>
      {invalidRows.length > 0 && (
        <Alert className="uw-model-inline-alert" type="error" title={`存在非法组合（${invalidRows.length} 个模型）`} />
      )}
      <div className="uw-model-savebar">
        <Typography.Text type="secondary">
          这些偏好对所有任务生效。运行中的回复保持当前设置，下一轮开始使用新设置。
        </Typography.Text>
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={saving} disabled={saveDisabled} onClick={() => void save()}>
            保存设置
          </Button>
        </Space>
      </div>
    </Modal>
  );
}
