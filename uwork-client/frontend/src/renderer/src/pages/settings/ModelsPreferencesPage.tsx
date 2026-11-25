import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Space, Switch, Table, Tabs, Tag, Tooltip, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { ModelRow, PreferencesResult } from "../../api";
import { ModelRatioColumn } from "../../components/ModelRatioColumn";

function LockIcon({ testId }: { testId: string }) {
  return (
    <span role="img" aria-label="锁定" data-testid={testId} title="该模型强制思考，开关已锁定">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5Zm-3 8V7a3 3 0 1 1 6 0v3H9Z" />
      </svg>
    </span>
  );
}

const LEVELS = ["off", "low", "medium", "high", "max"] as const;
type Level = (typeof LEVELS)[number];

const DEFAULT_LEVEL_LABELS: Record<string, string> = {
  off: "关",
  low: "低",
  medium: "中",
  high: "高",
  max: "最高",
};

const PRESETS: Record<string, { thinking: boolean; level: Level; display: boolean; ratio: number; label: string }> = {
  fast: { thinking: false, level: "off", display: false, ratio: 0.3, label: "极速" },
  balanced: { thinking: true, level: "medium", display: true, ratio: 0.5, label: "均衡" },
  deep: { thinking: true, level: "high", display: true, ratio: 0.75, label: "深度" },
};

interface EditState {
  thinking?: boolean;
  level?: string;
  display?: boolean;
  window_tokens?: number;
}

const kfmt = (tokens: number): string => (tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens));

export function ModelsPreferencesPage() {
  const [models, setModels] = useState<ModelRow[]>([]);
  const [prefs, setPrefs] = useState<PreferencesResult | null>(null);
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const [tab, setTab] = useState<string>("default");
  const [edits, setEdits] = useState<Record<string, EditState>>({});
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const settings = window.uwork.settings;
      if (!settings.models || !settings.preferences) {
        setBridgeMissing(true);
        return;
      }
      const catalog = await settings.models();
      setModels(catalog.models);
      setPrefs(await settings.preferences());
    })();
  }, []);

  const rowValue = (row: ModelRow): EditState => {
    const override = tab === "custom" ? (edits[row.model_id] ?? prefs?.overrides?.[row.model_id]) : undefined;
    const base: EditState = {
      thinking: true,
      level: row.default_level,
      display: true,
      window_tokens: row.slider_bounds
        ? Math.round(row.default_window_ratio * (row.context_size ?? 0))
        : undefined,
    };
    if (tab === "default" || !override) return base;
    return { ...base, ...override };
  };

  const invalidRows = useMemo(() => {
    const invalid: string[] = [];
    for (const row of models) {
      if (!row.is_available) continue;
      const value = rowValue(row);
      if (value.thinking && !value.level) invalid.push(row.model_id);
      if (value.thinking && !row.supports_thinking) invalid.push(row.model_id);
    }
    return invalid;
  }, [models, edits, tab, prefs]);

  const canSave = tab === "custom" && invalidRows.length === 0 && Object.keys(edits).length > 0;

  const applyEdit = (modelId: string, patch: EditState) => {
    setEdits((previous) => ({ ...previous, [modelId]: { ...(previous[modelId] ?? {}), ...patch } }));
  };

  const applyPreset = (key: keyof typeof PRESETS) => {
    const preset = PRESETS[key];
    const next: Record<string, EditState> = {};
    for (const row of models) {
      if (!row.is_available) continue;
      next[row.model_id] = {
        thinking: !row.supports_thinking ? false : row.thinking_forced ? true : preset.thinking,
        level: !row.supports_thinking ? "off" : preset.level,
        display: preset.display,
        window_tokens: row.slider_bounds
          ? Math.round(preset.ratio * (row.context_size ?? 0))
          : undefined,
      };
    }
    setEdits(next);
    message.info(`已套用「${preset.label}」预设，仍可逐模型调整`);
  };

  const resetModel = (modelId: string) => {
    setEdits((previous) => {
      const next = { ...previous };
      delete next[modelId];
      return next;
    });
  };

  const resetAll = () => {
    setEdits({});
    message.success("已重置全部模型为默认档");
  };

  const save = async () => {
    const settings = window.uwork.settings;
    if (!settings.savePreferences || !settings.preferences) return;
    const overrides: Record<string, unknown> = { ...(prefs?.overrides ?? {}) };
    for (const [modelId, edit] of Object.entries(edits)) overrides[modelId] = edit;
    const result = await settings.savePreferences({
      defaults: (prefs?.defaults as Record<string, unknown>) ?? {},
      overrides,
    });
    if (result.status === 200) {
      setSavedNotice("已保存，下一轮生效（当前轮仍使用旧设置）");
      message.success("已保存，下一轮生效（当前轮仍使用旧设置）");
      setEdits({});
      setPrefs(await settings.preferences());
    } else {
      message.error("保存失败，请稍后重试（本地修改未提交）");
    }
  };

  const columns: ColumnsType<ModelRow> = [
    {
      title: "模型",
      dataIndex: "label",
      key: "model",
      render: (_: unknown, row: ModelRow) => (
        <Space direction="vertical" size={0}>
          <Space size={4}>
            <span>{row.label}</span>
            {!row.has_official_card && <Tag>兼容端点</Tag>}
            {row.thinking_forced && <LockIcon testId={`lock-${row.model_id}`} />}
          </Space>
          {!row.is_available && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              不可用：{row.unavailable_reason ?? "原因未知"}
            </Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: "倍率",
      key: "ratio",
      render: (_: unknown, row: ModelRow) => <ModelRatioColumn modelId={row.model_id} />,
    },
    {
      title: "思考开关",
      key: "thinking",
      render: (_: unknown, row: ModelRow) => {
        const value = rowValue(row);
        if (!row.supports_thinking) {
          return <Tooltip title="该模型不支持思考"><Switch disabled size="small" /></Tooltip>;
        }
        if (row.thinking_forced) {
          return (
            <Tooltip title="该模型强制思考，开关已锁定">
              <Switch checked disabled size="small" data-testid={`switch-${row.model_id}`} />
            </Tooltip>
          );
        }
        return (
          <Switch
            checked={value.thinking ?? false}
            disabled={tab === "default" || !row.is_available}
            size="small"
            aria-label={`thinking-${row.model_id}`}
            onChange={(checked) => applyEdit(row.model_id, { thinking: checked, level: checked ? value.level ?? "medium" : "off" })}
          />
        );
      },
    },
    {
      title: "强度",
      key: "level",
      render: (_: unknown, row: ModelRow) => {
        const value = rowValue(row);
        if (!row.supports_thinking) return <Tag>不支持思考</Tag>;
        if (!value.thinking) return <Tag>已关闭</Tag>;
        const labels = row.budget_only && Object.keys(row.level_labels).length > 0 ? row.level_labels : DEFAULT_LEVEL_LABELS;
        const options = LEVELS.filter((level) => !(row.thinking_forced && level === "off"));
        return (
          <select
            aria-label={`level-${row.model_id}`}
            disabled={tab === "default" || !row.is_available}
            value={value.level ?? ""}
            style={{ minWidth: 110 }}
            onChange={(event) => applyEdit(row.model_id, { level: event.target.value })}
          >
            {!value.level && <option value="">请选择强度</option>}
            {options.map((level) => (
              <option key={level} value={level}>{labels[level] ?? level}</option>
            ))}
          </select>
        );
      },
    },
    {
      title: "显示状态",
      key: "display",
      render: (_: unknown, row: ModelRow) => (
        <Switch
          checked={rowValue(row).display ?? false}
          disabled={tab === "default" || !row.is_available || !row.supports_thinking}
          size="small"
          aria-label={`display-${row.model_id}`}
          onChange={(checked) => applyEdit(row.model_id, { display: checked })}
        />
      ),
    },
    {
      title: "上下文窗口",
      key: "window",
      render: (_: unknown, row: ModelRow) => {
        const value = rowValue(row);
        if (!row.slider_bounds || !row.context_size) {
          return <Tag>窗口未知（无官方卡）</Tag>;
        }
        const [min, max] = row.slider_bounds;
        const current = Math.min(max, Math.max(min, value.window_tokens ?? min));
        const ratio = Math.round((current / row.context_size) * 100);
        return (
          <Space direction="vertical" size={0} style={{ width: 260 }}>
            <input
              type="range"
              min={min}
              max={max}
              step={Math.max(1, Math.round((max - min) / 100))}
              value={current}
              disabled={tab === "default" || !row.is_available}
              aria-label={`window-${row.model_id}`}
              onChange={(event) => applyEdit(row.model_id, { window_tokens: Number(event.target.value) })}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {kfmt(current)} / {kfmt(row.context_size)} · 占模型上限 {ratio}%（下限 {kfmt(min)}：系统保留输出与压缩缓冲）
            </Typography.Text>
          </Space>
        );
      },
    },
    {
      title: "倍率",
      key: "price",
      render: (_: unknown, row: ModelRow) => {
        const price = row.price;
        if (!price) return <Tag>价格未知</Tag>;
        const factor = Number(price.output_credits_per_ktok ?? 0);
        return (
          <Tooltip
            title={`输入 ${String(price.input_credits_per_ktok ?? "—")} / 输出 ${String(price.output_credits_per_ktok ?? "—")} 积分每千 token（v${price.rate_version}）`}
          >
            <Tag color="blue">输出 ×{factor}</Tag>
          </Tooltip>
        );
      },
    },
    {
      title: "操作",
      key: "actions",
      render: (_: unknown, row: ModelRow) =>
        tab === "custom" ? (
          <Button size="small" onClick={() => resetModel(row.model_id)}>重置为默认</Button>
        ) : null,
    },
  ];

  return (
    <Card>
      <Typography.Title level={4}>模型偏好</Typography.Title>
      {bridgeMissing && (
        <Alert type="warning" message="模型偏好通道不可用（本地内核通道未就绪），偏好设置暂不可用。"
          style={{ marginBottom: 12 }} data-testid="preferences-bridge-missing" />
      )}
      {prefs?.cached_at && (
        <Alert type="warning" message={`云端不可达：正在使用本地缓存（缓存于 ${prefs.cached_at}），修改将标注未同步`}
          style={{ marginBottom: 12 }} />
      )}
      <Tabs activeKey={tab} onChange={setTab} items={[
        { key: "default", label: "默认" },
        { key: "custom", label: "自定义" },
      ]} />
      <Space style={{ marginBottom: 12 }} wrap>
        {(Object.keys(PRESETS) as Array<keyof typeof PRESETS>).map((key) => (
          <Button key={key} size="small" onClick={() => applyPreset(key)} disabled={tab !== "custom"}>
            套用「{PRESETS[key].label}」
          </Button>
        ))}
        <Button size="small" danger disabled={tab !== "custom"} onClick={resetAll}>重置全部</Button>
        <Button type="primary" disabled={!canSave} onClick={save} data-testid="save-preferences">保存</Button>
      </Space>
      {invalidRows.length > 0 && (
        <Alert type="error" message={`存在非法组合（${invalidRows.length} 个模型）：开思考必须选择强度，且仅支持思考的模型可开启`}
          style={{ marginBottom: 12 }} />
      )}
      {savedNotice && <Alert type="success" message={savedNotice} style={{ marginBottom: 12 }} />}
      <Table<ModelRow>
        rowKey="model_id"
        size="small"
        columns={columns}
        dataSource={models}
        pagination={false}
        scroll={{ y: 480 }}
        rowClassName={(row) => (row.is_available ? "" : "uwork-row-disabled")}
        onRow={(row) => ({
          style: row.is_available ? {} : { opacity: 0.45, pointerEvents: "none" },
          "data-unavailable": row.unavailable_reason ?? undefined,
          "aria-disabled": !row.is_available,
        })}
      />
    </Card>
  );
}
