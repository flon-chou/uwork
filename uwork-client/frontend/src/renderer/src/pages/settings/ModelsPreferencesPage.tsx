import { useMemo, useState } from "react";
import { Alert, Button, Card, Select, Slider, Space, Switch, Table, Tag, Tooltip, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { ModelRow, OverrideEntry } from "../../api";
import { LockOutlined } from "@ant-design/icons";
import { ModelRatioHover } from "../../components/ModelRatioHover";
import { QueryState } from "../../components/QueryState";
import { useModelCatalog, useModelPreferences } from "../../queries/settings";

const LEVELS = ["off", "low", "medium", "high", "max"] as const;
const LEVEL_LABELS: Record<string, string> = { off: "关", low: "低", medium: "中", high: "高", max: "最高" };
const PRESETS: Record<string, { thinking: boolean; level: string; display: boolean; ratio: number; label: string }> = {
  fast: { thinking: false, level: "off", display: false, ratio: 0.3, label: "极速" },
  balanced: { thinking: true, level: "medium", display: true, ratio: 0.5, label: "均衡" },
  deep: { thinking: true, level: "high", display: true, ratio: 0.75, label: "深度" },
};
const kfmt = (tokens: number) => tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens);

function baseValue(row: ModelRow): OverrideEntry {
  return {
    thinking: row.supports_thinking ? row.thinking_forced || row.default_level !== "off" : false,
    level: row.supports_thinking ? row.default_level : "off",
    display: row.supports_thinking,
    window_tokens: row.slider_bounds ? Math.round(row.default_window_ratio * (row.context_size ?? 0)) : undefined,
  };
}

export function ModelsPreferencesPage() {
  const catalog = useModelCatalog();
  const preferences = useModelPreferences();
  const [edits, setEdits] = useState<Record<string, OverrideEntry>>({});
  const [saving, setSaving] = useState(false);
  const models = catalog.data?.models ?? [];
  const prefs = preferences.data;
  const valueOf = (row: ModelRow): OverrideEntry => ({ ...baseValue(row), ...(prefs?.overrides?.[row.model_id] ?? {}), ...(edits[row.model_id] ?? {}) });
  const invalidRows = useMemo(() => models.filter((row) => {
    if (!row.is_available) return false;
    const value = valueOf(row);
    return Boolean(value.thinking && (!row.supports_thinking || (edits[row.model_id] !== undefined && (!value.level || value.level === "off"))));
  }), [models, edits, prefs]);
  const applyEdit = (modelId: string, patch: OverrideEntry) => setEdits((previous) => ({ ...previous, [modelId]: { ...(previous[modelId] ?? {}), ...patch } }));
  const resetModel = (modelId: string) => setEdits((previous) => { const next = { ...previous }; delete next[modelId]; return next; });
  const applyPreset = (key: string) => {
    const preset = PRESETS[key];
    const next: Record<string, OverrideEntry> = {};
    for (const row of models) {
      if (!row.is_available) continue;
      next[row.model_id] = {
        thinking: row.supports_thinking ? row.thinking_forced || preset.thinking : false,
        level: row.supports_thinking ? preset.level : "off",
        display: preset.display,
        window_tokens: row.slider_bounds ? Math.round(preset.ratio * (row.context_size ?? 0)) : undefined,
      };
    }
    setEdits(next);
    message.info(`已套用「${preset.label}」预设，仍可逐模型调整`);
  };
  const save = async () => {
    if (!window.uwork.settings.savePreferences || prefs === undefined) return;
    setSaving(true);
    try {
      const overrides: Record<string, OverrideEntry> = { ...(prefs.overrides ?? {}), ...edits };
      const result = await window.uwork.settings.savePreferences({ defaults: prefs.defaults, overrides });
      if (result.status !== 200) { message.error("保存失败，请稍后重试"); return; }
      setEdits({});
      await preferences.refetch();
      message.success("已保存，下一轮生效");
    } finally { setSaving(false); }
  };
  const columns: ColumnsType<ModelRow> = [
    { title: "模型", dataIndex: "label", render: (_: unknown, row) => <Space orientation="vertical" size={0}><Space size={4}><span>{row.label}</span>{row.thinking_forced && <LockOutlined data-testid={`lock-${row.model_id}`} title="该模型强制思考" />}</Space>{!row.is_available && <Typography.Text type="secondary">不可用：{row.unavailable_reason ?? "原因未知"}</Typography.Text>}</Space> },
    { title: "倍率", key: "ratio", render: (_: unknown, row) => <ModelRatioHover modelId={row.model_id} /> },
    { title: "思考开关", key: "thinking", render: (_: unknown, row) => {
      const value = valueOf(row);
      return <Tooltip title={row.supports_thinking ? row.thinking_forced ? "该模型强制思考" : undefined : "该模型不支持思考"}>
        <Switch size="small" aria-label={`thinking-${row.model_id}`} checked={value.thinking ?? false}
          disabled={!row.is_available || !row.supports_thinking || row.thinking_forced}
          data-testid={`switch-${row.model_id}`}
          onChange={(checked) => applyEdit(row.model_id, { thinking: checked, level: checked ? value.level ?? "medium" : "off" })} />
      </Tooltip>;
    } },
    { title: "强度", key: "level", render: (_: unknown, row) => {
      const value = valueOf(row);
      if (!row.supports_thinking) return <Tag>不支持思考</Tag>;
      if (!value.thinking) return <Tag>已关闭</Tag>;
      const labels = row.budget_only && Object.keys(row.level_labels).length > 0 ? row.level_labels : LEVEL_LABELS;
      return <Space orientation="vertical" size={0}><Select aria-label={`level-${row.model_id}`} size="small" value={value.level}
        disabled={!row.is_available} options={LEVELS.filter((level) => !(row.thinking_forced && level === "off")).map((level) => ({ value: level, label: labels[level] ?? level }))}
        onChange={(level) => applyEdit(row.model_id, { level })} /><Typography.Text type="secondary">默认 {labels[row.default_level] ?? row.default_level}</Typography.Text></Space>;
    } },
    { title: "显示状态", key: "display", render: (_: unknown, row) => <Switch size="small" aria-label={`display-${row.model_id}`} checked={valueOf(row).display ?? false}
      disabled={!row.is_available || !row.supports_thinking} onChange={(checked) => applyEdit(row.model_id, { display: checked })} /> },
    { title: "上下文窗口", key: "window", render: (_: unknown, row) => {
      if (!row.slider_bounds || !row.context_size) return <Tag>窗口未知</Tag>;
      const [min, max] = row.slider_bounds;
      const current = Math.min(max, Math.max(min, valueOf(row).window_tokens ?? min));
      return <Space orientation="vertical" size={0}><div role="slider" aria-label={`window-${row.model_id}`} aria-valuemin={min} aria-valuemax={max} aria-valuenow={current}><Slider min={min} max={max} value={current}
        disabled={!row.is_available} onChange={(value) => applyEdit(row.model_id, { window_tokens: value })} /></div>
        <Typography.Text type="secondary">{kfmt(current)} / {kfmt(row.context_size)} · 占模型上限 {Math.round(current / row.context_size * 100)}%（下限 {kfmt(min)}：系统保留输出与压缩缓冲）</Typography.Text></Space>;
    } },
    { title: "操作", key: "actions", render: (_: unknown, row) => <Button size="small" onClick={() => resetModel(row.model_id)}>恢复默认</Button> },
  ];
  return (
    <Card>
      <Typography.Title level={4}>模型偏好</Typography.Title>
      {preferences.error instanceof Error && "bridgeMissing" in preferences.error && (
        <Alert type="warning" data-testid="preferences-bridge-missing" title="模型偏好通道不可用" description="本地内核通道未就绪，偏好设置暂不可用。" />
      )}
      <QueryState query={catalog}>{() => <QueryState query={preferences}>{() => <>
        {prefs?.cached_at && <Alert type="warning" title={`正在使用本地缓存（缓存于 ${prefs.cached_at}），修改将标注未同步`} />}
        <Space wrap className="uw-preset-actions">
          {Object.keys(PRESETS).map((key) => <Button key={key} size="small" onClick={() => applyPreset(key)}>套用「{PRESETS[key].label}」</Button>)}
          <Button size="small" onClick={() => setEdits({})}>重置全部</Button>
        </Space>
        {invalidRows.length > 0 && <Alert type="error" title={`存在非法组合（${invalidRows.length} 个模型）`} />}
        <div className="uw-model-savebar">
          <Typography.Text type="secondary">{Object.keys(edits).length > 0 ? `未保存 ${Object.keys(edits).length} 个模型` : "所有更改已保存"}</Typography.Text>
          <Button type="primary" data-testid="save-preferences" loading={saving} disabled={Object.keys(edits).length === 0 || invalidRows.length > 0} onClick={() => void save()}>保存</Button>
        </div>
        <Table<ModelRow> rowKey="model_id" size="small" columns={columns} dataSource={models} pagination={false} scroll={{ x: 960, y: 480 }}
          onRow={(row) => ({ "aria-disabled": !row.is_available, className: row.is_available ? undefined : "uwork-row-disabled" })} />
      </>}</QueryState>}</QueryState>
    </Card>
  );
}
