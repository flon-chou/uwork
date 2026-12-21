import { LockOutlined } from "@ant-design/icons";
import { Select, Slider, Space, Switch, Tag, Tooltip, Typography } from "antd";
import type { ModelRow, OverrideEntry } from "../../api";

const LEVELS = ["off", "low", "medium", "high", "xhigh", "max"] as const;
const PLATFORM_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
const LEVEL_LABELS: Record<string, string> = { off: "关", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大" };
const kfmt = (tokens: number) => tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens);

export interface CellProps {
  row: ModelRow;
  value: OverrideEntry;
  onChange: (patch: OverrideEntry) => void;
}

export function ThinkingCell({ row, value, onChange }: CellProps) {
  return (
    <Tooltip title={row.supports_thinking == null ? "上游未提供思考能力" : row.supports_thinking ? row.thinking_forced ? "该模型强制思考" : undefined : "该模型不支持思考"}>
      <span>
        <Switch
          size="small"
          aria-label={`thinking-${row.model_id}`}
          checked={value.thinking ?? false}
          disabled={!row.is_available || !row.supports_thinking || row.thinking_forced}
          data-testid={`switch-${row.model_id}`}
          onChange={(checked) => {
            const hasLevels = row.source === "custom" || Object.keys(row.level_map).length > 0;
            const fallback = value.level && value.level !== "off"
              ? value.level
              : row.default_level && row.default_level !== "off"
                ? row.default_level
                : (row.thinking_levels?.[0] ?? "medium");
            onChange({
              thinking: checked,
              level: hasLevels ? checked ? fallback : "off" : undefined,
            });
          }}
        />
        {row.thinking_forced && <LockOutlined data-testid={`lock-${row.model_id}`} title="该模型强制思考" />}
      </span>
    </Tooltip>
  );
}

export function LevelCell({ row, value, onChange }: CellProps) {
  // 「上游未提供（能力未知/档位未提供）」与「明确不支持深度思考」区分展示；无档位信息不设档位控件
  if (row.supports_thinking == null) return <Tag>能力未知</Tag>;
  if (!row.supports_thinking) return <Tag>不支持思考</Tag>;
  if (!value.thinking) return <Tag>已关闭</Tag>;
  const platform = row.source !== "custom";
  if (platform && Object.keys(row.level_map).length === 0) {
    return <Tag>{Array.isArray(row.thinking_levels) && row.thinking_levels.length === 0 ? "无思考档位" : "档位未提供"}</Tag>;
  }
  const labels = LEVEL_LABELS;
  const options: string[] = platform && Array.isArray(row.thinking_levels) && row.thinking_levels.length > 0
    ? row.thinking_levels
    : [...PLATFORM_LEVELS];
  const defaultLabel = row.default_level
    ? labels[row.default_level] ?? row.default_level
    : "无";
  return (
    <Space orientation="vertical" size={0}>
      <Select
        aria-label={`level-${row.model_id}`}
        size="small"
        value={value.level}
        disabled={!row.is_available}
        options={options.map((level) => ({
          value: level,
          label: labels[level] ?? level,
        }))}
        onChange={(level) => onChange({ level })}
      />
      <Typography.Text type="secondary">默认 {defaultLabel}</Typography.Text>
    </Space>
  );
}

export function DisplayCell({ row, value, onChange }: CellProps) {
  return (
    <Switch
      size="small"
      aria-label={`display-${row.model_id}`}
      checked={value.display ?? false}
      disabled={!row.is_available || !row.supports_thinking}
      onChange={(checked) => onChange({ display: checked })}
    />
  );
}

export function WindowCell({ row, value, onChange }: CellProps) {
  if (!row.slider_bounds || !row.context_size) return <Tag>窗口未知</Tag>;
  const [min, max] = row.slider_bounds;
  if (min > max) return <Tag>窗口未知</Tag>;
  // 滑杆钳到区间；混合地板下大窗口模型出厂默认恰在下限（§9.4）
  const current = Math.min(max, Math.max(min, value.window_tokens ?? min));
  return (
    <Space orientation="vertical" size={0}>
      <Slider
        ariaLabelForHandle={`window-${row.model_id}`}
        min={min}
        max={max}
        value={current}
        disabled={!row.is_available || (row.source === "custom" && !row.supports_thinking)}
        onChange={(windowTokens) => onChange({ window_tokens: windowTokens })}
      />
      <Typography.Text type="secondary">
        {kfmt(current)} / {kfmt(row.context_size)} · 达到阈值触发压缩
        （下限 {kfmt(min)}：系统保留输出与压缩缓冲）
      </Typography.Text>
    </Space>
  );
}
