/**
 * 设置页（阶段 5 T-d07 外观段；US-CLI-70）：外观三选一（light/dark/system），
 * 即时生效持久化无需重启；跟随系统解析 OS 偏好；token 单源见 theme.ts。
 * 泳道 c T-c03 将在本页追加「模型偏好」页签（共享文件串行合并）。
 * 负例红线：设置面不提供壁纸/拟态玻璃/自定义 CSS 注入入口（§11.1 键域只含 appearance.mode）。
 */

import { Alert, Button, Card, Modal, Segmented, Space, Switch, Table, Tabs, Tag, Tooltip, Typography, message } from "antd";
import { useQuery } from "@tanstack/react-query";
import { appearanceStore, useAppearanceMode } from "../appearanceStore";
import { themeStore, useThemeId } from "../themeStore";
import { SKINS } from "../theme/skins";
import type { AppearanceMode } from "../theme";
import { useEffect, useMemo, useState } from "react";
import type {ColumnsType} from "antd/es/table";
import type {ModelRow, OverrideEntry, PreferencesResult} from "../api";
// T-d05 接线（泳道合并）：偏好页倍率列（三处同源之二；§5.7 展示位置②）
import { ModelRatioColumn } from "../components/ModelRatioColumn";
import "./settings.css";

const MODE_OPTIONS: Array<{ label: string; value: AppearanceMode }> = [
  { label: "浅色", value: "light" },
  { label: "深色", value: "dark" },
  { label: "跟随系统", value: "system" },
];

/** 关于与更新段（T-d08）：当前版本＋stable 通道展示＋手动检查/下载/确认安装。 */
function AboutAndUpdate() {
  const { data: status } = useQuery({
    queryKey: ["updater-status"],
    staleTime: Infinity,
    queryFn: () =>
      // 防御：偏好域单测桩桥可无 updater 段（关于段渲染占位版本）
      (window.uwork.updater as { status?: () => Promise<{ version: string; channel: string }> } | undefined)?.status?.() ??
        Promise.resolve({ version: "—", channel: "stable" }),
  });
  const [available, setAvailable] = useState<{ version: string; notes: string } | null>(null);
  const [downloaded, setDownloaded] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // 主进程推送的发现新版本事件（启动延迟/每日检查；发现仅提示）
  useEffect(() => {
    const off = (window.uwork.updater as { onEvent?: (l: (e: { event: string; payload: Record<string, unknown> }) => void) => () => void } | undefined)?.onEvent?.((event) => {
      if (event.event === "update-available") {
        setAvailable({
          version: String(event.payload.version ?? ""),
          notes: String(event.payload.notes ?? ""),
        });
      }
    });
    return off;
  }, []);

  const checkNow = async () => {
    setChecking(true);
    try {
      const result = (await window.uwork.updater.checkNow()) as {
        status: string;
        version?: string;
        notes?: string;
      };
      if (result.status === "available") {
        setAvailable({ version: result.version ?? "", notes: result.notes ?? "" });
      }
    } finally {
      setChecking(false);
    }
  };

  const download = async () => {
    const result = (await window.uwork.updater.download()) as { status: string; version?: string };
    if (result.status === "ready") {
      setDownloaded(result.version ?? "");
    }
  };

  return (
    <div data-testid="about-update">
      <Typography.Paragraph strong>关于与更新</Typography.Paragraph>
      <Typography.Paragraph>
        当前版本 {status?.version ?? "…"} · 更新通道 {status?.channel ?? "stable"}（MVP 仅 stable 通道）
      </Typography.Paragraph>
      <Button onClick={() => void checkNow()} loading={checking}>
        检查更新
      </Button>
      {available !== null && (
        <Alert
          data-testid="update-available"
          style={{ marginTop: 12 }}
          type="info"
          showIcon
          message={`发现新版本 ${available.version}`}
          description={
            <Space direction="vertical">
              <Typography.Text>{available.notes || "（无版本说明）"}</Typography.Text>
              <Button onClick={() => void download()}>下载更新</Button>
            </Space>
          }
        />
      )}
      {downloaded !== null && (
        <Alert
          data-testid="update-ready"
          style={{ marginTop: 12 }}
          type="success"
          showIcon
          message={`新版本 ${downloaded} 已下载（已通过平台签名与完整性校验）`}
          action={<Button type="primary" onClick={() => setConfirmOpen(true)}>安装更新</Button>}
        />
      )}
      <Modal
        open={confirmOpen}
        title="确认安装更新"
        okText="退出并安装"
        cancelText="稍后"
        onOk={() => void window.uwork.updater.installConfirmed()}
        onCancel={() => setConfirmOpen(false)}
      >
        <Typography.Paragraph>
          确认后将退出应用并拉起已通过验签的安装器完成升级；本地数据与账号数据不受影响，
          安装失败可保留旧版重试。
        </Typography.Paragraph>
      </Modal>
    </div>
  );
}

export function Settings() {
  const mode = useAppearanceMode();
  const skinId = useThemeId();

  // 恢复持久化外观（settings.device.json → store；恢复失败保持默认 system）
  useEffect(() => {
    // 外观恢复（settings.device.json；桩桥/偏好域单测可无此成员——防御式读取）
    void Promise.resolve(
      window.uwork.settings.getAppearance?.() ?? Promise.resolve({ mode: "system" }),
    ).then((result) => {
      if (result.mode === "light" || result.mode === "dark" || result.mode === "system") {
        appearanceStore.set(result.mode);
      }
      if (typeof result.theme === "string") themeStore.set(result.theme);
    });
  }, []);

  const change = (next: AppearanceMode) => {
    appearanceStore.set(next);
    void window.uwork.settings.setAppearance(next);
  };

  const changeSkin = (next: string) => {
    themeStore.set(next);
    void window.uwork.settings.setTheme?.(next);
  };

  return (
    <div className="uw-page">
      <div className="uw-page-inner">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">设置</h1>
            <p className="uw-page-sub">外观、模型偏好与版本更新</p>
          </div>
        </div>
        <Space direction="vertical" style={{ width: "100%" }} size="large">
          <Card title="外观" size="small">
            <div data-testid="appearance-mode">
              <Segmented
                aria-label="外观模式"
                options={MODE_OPTIONS}
                value={mode}
                onChange={(value) => change(value as AppearanceMode)}
              />
              <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
                浅色 / 深色 / 跟随系统（跟随系统时按操作系统外观即时解析）；变更即时生效并持久化，无需重启。
              </Typography.Paragraph>
            </div>
            <div data-testid="appearance-theme">
              <Typography.Paragraph strong style={{ marginBottom: 8 }}>皮肤</Typography.Paragraph>
              <div className="uw-skin-row">
                {SKINS.map((skin) => (
                  <button
                    key={skin.id}
                    type="button"
                    aria-label={`皮肤 ${skin.name}`}
                    aria-pressed={skinId === skin.id}
                    className={`uw-skin-card${skinId === skin.id ? " uw-skin-card-selected" : ""}`}
                    onClick={() => changeSkin(skin.id)}
                  >
                    <span className="uw-skin-swatches" aria-hidden="true">
                      <span className="uw-skin-swatch" style={{ background: skin.preview.surface }} />
                      <span className="uw-skin-swatch" style={{ background: skin.preview.primary }} />
                      <span className="uw-skin-swatch" style={{ background: skin.preview.accent }} />
                    </span>
                    <span className="uw-skin-name">{skin.name}</span>
                  </button>
                ))}
              </div>
              <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
                皮肤只替换表面与主色族；文字、状态色与几何保持不变，切换即时生效并持久化。
              </Typography.Paragraph>
            </div>
          </Card>
          {/* 泳道合并：模型偏好页（T-c03）与关于与更新（T-d08）堆叠段 */}
          <ModelPreferencesPage />
          <Card size="small">
            <AboutAndUpdate />
          </Card>
        </Space>
      </div>
    </div>
  );
}


// 设置 → 模型偏好页（T-c03；US-CLI-22/23/24/26；§9.2/§9.7/§9.9）：
// 两页签（默认/自定义）＋四控件表格（思考开关/强度五档含预算档文案/显示状态/
// 窗口滑杆区间刻度＋占上限百分比）＋三预设批量入口＋重置（单模型/全部）＋
// 倍率列（§5.7 悬浮展开）＋不可用整行置灰三原因＋强制思考锁图标＋
// 断网「缓存于 <时间>」标注＋「已保存，下一轮生效」反馈。
// 数据：settings.models（内核 /v1/models 合并视图）＋settings.preferences
// （云端偏好，断网回退本地缓存——§3.11.1）。渲染层零 electron 导入。


/** 锁图标（内联 SVG——@ant-design/icons 未入依赖，不为此新增包）。 */
function LockIcon({testId}: {testId: string}) {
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

/** 三预设（§9.7：降级为用户可选的批量设置入口；一键套用后仍可逐模型改）。 */
const PRESETS: Record<string, {thinking: boolean; level: Level; display: boolean; ratio: number; label: string}> = {
  fast: {thinking: false, level: "off", display: false, ratio: 0.3, label: "极速"},
  balanced: {thinking: true, level: "medium", display: true, ratio: 0.5, label: "均衡"},
  deep: {thinking: true, level: "high", display: true, ratio: 0.75, label: "深度"},
};

interface EditState {
  thinking?: boolean;
  level?: string;
  display?: boolean;
  window_tokens?: number;
}

const kfmt = (tokens: number): string => (tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens));

function ModelPreferencesPage() {
  const [models, setModels] = useState<ModelRow[]>([]);
  const [prefs, setPrefs] = useState<PreferencesResult | null>(null);
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const [tab, setTab] = useState<string>("default");
  const [edits, setEdits] = useState<Record<string, EditState>>({});
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const settings = window.uwork.settings;
      // 缺桥显式提示分支（M-4 后真实桥已就位；保留分支防降级/异常形态静默空白）
      if (!settings.models || !settings.preferences) {
        setBridgeMissing(true);
        return;
      }
      const catalog = await settings.models();
      setModels(catalog.models);
      setPrefs(await settings.preferences());
    })();
  }, []);

  /** 行当前值：自定义页签=覆盖值→默认档；默认页签=该模型默认档（只读展示）。 */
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
    return {...base, ...override};
  };

  /** 非法组合（US-CLI-24/§9.1）：开思考＋强度空=非法；不支持思考开思考=非法。 */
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
    setEdits((prev) => ({...prev, [modelId]: {...(prev[modelId] ?? {}), ...patch}}));
  };

  const applyPreset = (key: keyof typeof PRESETS) => {
    const preset = PRESETS[key];
    const next: Record<string, EditState> = {};
    for (const row of models) {
      if (!row.is_available) continue;
      next[row.model_id] = {
        // 预设也受能力约束：不支持思考的模型强制关（否则构成非法组合，US-CLI-24）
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
    setEdits((prev) => {
      const next = {...prev};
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
    const overrides: Record<string, unknown> = {...(prefs?.overrides ?? {})};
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
            <Typography.Text type="secondary" style={{fontSize: 12}}>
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
            onChange={(checked) => applyEdit(row.model_id, {thinking: checked, level: checked ? value.level ?? "medium" : "off"})}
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
            style={{minWidth: 110}}
            onChange={(event) => applyEdit(row.model_id, {level: event.target.value})}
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
          onChange={(checked) => applyEdit(row.model_id, {display: checked})}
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
          <Space direction="vertical" size={0} style={{width: 260}}>
            <input
              type="range"
              min={min}
              max={max}
              step={Math.max(1, Math.round((max - min) / 100))}
              value={current}
              disabled={tab === "default" || !row.is_available}
              aria-label={`window-${row.model_id}`}
              onChange={(event) => applyEdit(row.model_id, {window_tokens: Number(event.target.value)})}
            />
            <Typography.Text type="secondary" style={{fontSize: 12}}>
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
          <Button size="small" onClick={() => resetModel(row.model_id)}>
            重置为默认
          </Button>
        ) : null,
    },
  ];

  return (
    <Card style={{maxWidth: 1080, margin: "24px auto"}}>
      <Typography.Title level={4}>模型偏好</Typography.Title>
      {bridgeMissing && (
        <Alert
          type="warning"
          message="模型偏好通道不可用（本地内核通道未就绪），偏好设置暂不可用。"
          style={{marginBottom: 12}}
          data-testid="preferences-bridge-missing"
        />
      )}
      {prefs?.cached_at && (
        <Alert type="warning" message={`云端不可达：正在使用本地缓存（缓存于 ${prefs.cached_at}），修改将标注未同步`} style={{marginBottom: 12}} />
      )}
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          {key: "default", label: "默认"},
          {key: "custom", label: "自定义"},
        ]}
      />
      <Space style={{marginBottom: 12}} wrap>
        {(Object.keys(PRESETS) as Array<keyof typeof PRESETS>).map((key) => (
          <Button key={key} size="small" onClick={() => applyPreset(key)} disabled={tab !== "custom"}>
            套用「{PRESETS[key].label}」
          </Button>
        ))}
        <Button size="small" danger disabled={tab !== "custom"} onClick={resetAll}>
          重置全部
        </Button>
        <Button type="primary" disabled={!canSave} onClick={save} data-testid="save-preferences">
          保存
        </Button>
      </Space>
      {invalidRows.length > 0 && (
        <Alert type="error" message={`存在非法组合（${invalidRows.length} 个模型）：开思考必须选择强度，且仅支持思考的模型可开启`} style={{marginBottom: 12}} />
      )}
      {savedNotice && <Alert type="success" message={savedNotice} style={{marginBottom: 12}} />}
      <Table<ModelRow>
        rowKey="model_id"
        size="small"
        columns={columns}
        dataSource={models}
        pagination={false}
        scroll={{y: 480}}
        rowClassName={(row) => (row.is_available ? "" : "uwork-row-disabled")}
        onRow={(row) => ({
          style: row.is_available ? {} : {opacity: 0.45, pointerEvents: "none"},
          "data-unavailable": row.unavailable_reason ?? undefined,
          "aria-disabled": !row.is_available,
        })}
      />
    </Card>
  );
}


export default Settings;
