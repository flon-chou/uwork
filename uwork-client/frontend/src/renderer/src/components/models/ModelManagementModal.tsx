import { useMemo, useState } from "react";
import { InfoCircleOutlined, PlusOutlined, QuestionCircleOutlined } from "@ant-design/icons";
import { Alert, Button, Empty, Input, Modal, Segmented, Space, Table, Tag, Tooltip, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { CustomModelRow, ModelRow, OverrideEntry } from "../../api";
import { useCustomModels, useByokProviders } from "../../queries/customModels";
import { useModelCatalog, useModelPreferences } from "../../queries/settings";
import { isEmbeddingModel } from "../ModelPicker";
import { DisplayCell, LevelCell, ThinkingCell, WindowCell } from "./PreferenceCells";
import { ModelIcon } from "./ModelIcon";

type ModelTab = "platform" | "custom";

const PROTOCOL_LABEL: Record<string, string> = {
  openai: "OpenAI 兼容",
  anthropic: "Anthropic",
};

function ColumnHelp({ label, help }: { label: string; help: string }) {
  return (
    <span className="uw-th-help">
      {label}
      <Tooltip title={help}>
        <button type="button" className="uw-th-help-btn" aria-label={`${label}说明`}>
          <QuestionCircleOutlined aria-hidden />
        </button>
      </Tooltip>
    </span>
  );
}

function baseValue(row: ModelRow): OverrideEntry {
  const hasLevels = row.source === "custom" || Object.keys(row.level_map).length > 0;
  const defaultLevel = row.default_level && row.default_level !== "off"
    ? row.default_level
    : (row.thinking_levels?.[0] ?? "medium");
  return {
    thinking: row.supports_thinking ? row.thinking_forced || row.default_level !== "off" : false,
    level: hasLevels ? (row.supports_thinking ? defaultLevel : "off") : undefined,
    display: row.supports_thinking ?? false,
    window_tokens: row.default_window_tokens ?? undefined,
  };
}

export function toModelRow(custom: CustomModelRow): ModelRow {
  // 混合地板（§9.4；2026-11-29 裁定）：max(8192, min(0.30×size, 200000))
  const lower = Math.max(8192, Math.min(Math.ceil(0.3 * custom.context_size), 200_000));
  const upper = Math.floor(0.9 * custom.context_size);
  return {
    model_id: custom.model_id,
    model_class: "",
    label: custom.label,
    provider: custom.provider,
    icon_url: null,
    status: "active",
    context_size: custom.context_size,
    output_size: null,
    supports_thinking: custom.supports_thinking,
    thinking_forced: false,
    is_available: custom.enabled,
    unavailable_reason: custom.enabled ? null : "已停用",
    display_group: "自定义",
    sort_order: 0,
    default_level: "medium",
    // 自定义模型与平台同规则：小模型取最大安全窗口（软件设计 §9.4）
    default_window_tokens: Math.min(200_000, Math.floor(custom.context_size * 0.9)),
    level_map: {},
    price: null,
    slider_bounds: lower <= upper ? [lower, upper] : null,
    has_official_card: false,
    source: "custom",
    credential_id: custom.credential_id,
    credential_type: custom.credential_type,
    upstream_model: custom.upstream_model,
  };
}

export function ModelManagementModal({ open, onClose, onAdd }: {
  open: boolean;
  onClose: () => void;
  onAdd?: () => void;
}) {
  const catalog = useModelCatalog();
  const preferences = useModelPreferences();
  const customModels = useCustomModels();
  const [tab, setTab] = useState<ModelTab>("platform");
  const providers = useByokProviders(tab === "custom");
  const [keyword, setKeyword] = useState("");
  const [edits, setEdits] = useState<Record<string, OverrideEntry>>({});
  const [resets, setResets] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const prefs = preferences.data;
  const models = useMemo(() => {
    const source = tab === "platform"
      ? (catalog.data?.models ?? []).filter(
        (row) => row.source !== "custom" && row.is_available && !isEmbeddingModel(row),
      )
      : (customModels.data ?? [])
        .filter((row) => row.enabled && row.purpose !== "embedding")
        .map(toModelRow);
    const text = keyword.trim().toLowerCase();
    return source.filter((row) => {
      if (text && !(row.label.toLowerCase().includes(text) || row.model_id.toLowerCase().includes(text))) {
        return false;
      }
      return true;
    });
  }, [tab, keyword, catalog.data, customModels.data]);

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
      || ((row.source === "custom" || Object.keys(row.level_map).length > 0)
        && edits[row.model_id] !== undefined && (!value.level || value.level === "off"))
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
      key: "name",
      render: (_: unknown, row) => {
        const protocol = (customModels.data ?? []).find((item) => item.model_id === row.model_id)?.protocol ?? "";
        return (
          <div className="uw-model-name-cell">
            <ModelIcon
              iconUrl={row.icon_url ?? providers.data?.find((item) => item.provider === row.provider)?.icon_url}
              custom={row.source === "custom"}
              size={20}
            />
            <span className="uw-model-name-text" title={row.label}>{row.label}</span>
            {row.source === "custom" && (
              <Tag>
                {PROTOCOL_LABEL[protocol] ?? "自定义"}
              </Tag>
            )}
            {dirty(row.model_id) && (
              <Button size="small" type="link" className="uw-model-reset" onClick={() => resetModel(row.model_id)}>恢复默认</Button>
            )}
          </div>
        );
      },
    },
    { title: "思考", key: "thinking", width: 76, render: (_: unknown, row) => (
      <ThinkingCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} />
    ) },
    {
      title: (
        <ColumnHelp
          label="思考强度"
          help="选项为模型支持的档位（低 / 中 / 高 / 极高 / 最大）；下拉列表中带「默认」标记的是平台默认档。"
        />
      ),
      key: "level",
      width: 116,
      render: (_: unknown, row) => (
        <LevelCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} />
      ),
    },
    { title: "显示状态", key: "display", width: 96, render: (_: unknown, row) => (
      <DisplayCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} />
    ) },
    {
      title: (
        <ColumnHelp
          label="上下文窗口"
          help="达到该窗口时触发上下文压缩；下限为系统保留输出与压缩缓冲，随模型上下文上限不同而不同。"
        />
      ),
      key: "window",
      width: 320,
      render: (_: unknown, row) => (
        <WindowCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} />
      ),
    },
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
      rootClassName="uw-model-manage-modal"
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
      <div className="uw-model-filter">
        <Input.Search
          aria-label="搜索模型"
          placeholder="搜索名称或模型 ID"
          allowClear
          value={keyword}
          className="uw-model-search"
          onChange={(event) => setKeyword(event.target.value)}
        />
        {tab === "custom" && onAdd !== undefined && (
          <Button
            type="primary"
            icon={<PlusOutlined aria-hidden />}
            className="uw-model-add-action"
            onClick={onAdd}
          >
            添加模型
          </Button>
        )}
      </div>
      <div className="uw-model-table-wrap" role="region" aria-label="模型偏好表" tabIndex={0}>
        <Table<ModelRow>
          rootClassName="uw-model-table"
          rowKey="model_id"
          columns={columns}
          dataSource={models}
          loading={loading}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          scroll={{ x: 860 }}
          locale={{
            emptyText: keyword ? (
              <Empty description="当前搜索或筛选无结果">
                <Button
                  size="small"
                  onClick={() => { setKeyword(""); }}
                >
                  清空搜索
                </Button>
              </Empty>
            ) : undefined,
          }}
          onRow={(row) => ({ "aria-disabled": !row.is_available })}
        />
      </div>
      {invalidRows.length > 0 && (
        <Alert className="uw-model-inline-alert" type="error" title={`存在非法组合（${invalidRows.length} 个模型）`} />
      )}
      <div className="uw-model-savebar">
        <Typography.Text type="secondary" className="uw-model-save-note">
          <InfoCircleOutlined aria-hidden />
          <span>这些偏好对所有任务生效。运行中的回复保持当前设置，下一轮开始使用新设置。</span>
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
