import { LockOutlined } from "@ant-design/icons";
import { Select, Slider, Switch, Tag, Tooltip } from "antd";
import type { ModelRow, OverrideEntry } from "../../api";

const PLATFORM_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
const LEVEL_LABELS: Record<string, string> = { off: "关", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大" };
const kfmt = (tokens: number) => tokens >= 1_000_000
  ? `${tokens / 1_000_000}M`
  : tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens);

/** 上下文窗口只提供这三档；新增档位改这张表即可（用户裁定 2026-12-24）。 */
const WINDOW_TIERS = [200_000, 400_000, 1_000_000] as const;

export interface CellProps {
  row: ModelRow;
  value: OverrideEntry;
  onChange: (patch: OverrideEntry) => void;
}

export function ThinkingCell({ row, value, onChange }: CellProps) {
  return (
    <Tooltip title={row.supports_thinking == null ? "上游未提供思考能力" : row.supports_thinking ? row.thinking_forced ? "该模型强制思考" : undefined : "该模型不支持思考"}>
      <span className="uw-thinking-cell">
        <Switch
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
  const options: string[] = platform && Array.isArray(row.thinking_levels) && row.thinking_levels.length > 0
    ? row.thinking_levels
    : [...PLATFORM_LEVELS];
  return (
    <Select
      className="uw-level-select"
      aria-label={`level-${row.model_id}`}
      variant="borderless"
      size="small"
      value={value.level}
      disabled={!row.is_available}
      options={options.map((level) => ({
        value: level,
        label: LEVEL_LABELS[level] ?? level,
      }))}
      optionRender={(option) => {
        const level = String(option.value);
        return (
          <span className="uw-level-option">
            {LEVEL_LABELS[level] ?? level}
            {level === row.default_level && <span className="uw-level-option-default">默认</span>}
          </span>
        );
      }}
      onChange={(level) => onChange({ level })}
    />
  );
}

export function DisplayCell({ row, value, onChange }: CellProps) {
  return (
    <Switch
      aria-label={`display-${row.model_id}`}
      checked={value.display ?? false}
      disabled={!row.is_available || !row.supports_thinking}
      onChange={(checked) => onChange({ display: checked })}
    />
  );
}

export function WindowCell({ row, value, onChange }: CellProps) {
  const contextSize = row.context_size;
  if (!contextSize) return <Tag>窗口未知</Tag>;
  const tiers = WINDOW_TIERS.filter((tier) => tier <= contextSize);
  // 三档都容不下的小模型不提供选择，按模型最大窗口走
  if (tiers.length === 0) return <Tag>{kfmt(row.default_window_tokens ?? contextSize)}</Tag>;
  if (tiers.length === 1) return <Tag>{kfmt(tiers[0])}</Tag>;
  const current = value.window_tokens;
  const index = current === undefined
    ? 0
    : tiers.reduce((best, tier, at) => (Math.abs(tier - current) < Math.abs(tiers[best] - current) ? at : best), 0);
  const tokensAt = (at: number) => tiers[at] ?? tiers[0];
  return (
    <div className="uw-window-cell">
      <Slider
        className="uw-window-slider"
        ariaLabelForHandle={`window-${row.model_id}`}
        ariaValueTextFormatterForHandle={(at) => kfmt(tokensAt(at))}
        min={0}
        max={tiers.length - 1}
        step={1}
        value={index}
        disabled={!row.is_available || (row.source === "custom" && !row.supports_thinking)}
        tooltip={{ formatter: (at) => kfmt(tokensAt(at ?? index)) }}
        onChange={(at) => onChange({ window_tokens: tokensAt(at) })}
      />
      <div className="uw-window-scale" aria-hidden="true">
        <span className="uw-window-scale-ticks" />
        <span className="uw-window-scale-labels">
          {tiers.map((tier) => (
            <span key={tier}>{kfmt(tier)}</span>
          ))}
        </span>
      </div>
    </div>
  );
}
