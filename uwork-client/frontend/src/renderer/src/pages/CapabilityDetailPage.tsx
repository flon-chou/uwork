// 能力详情整页（2026-12-25 版式整改轮）：/capabilities/:kind/:id
// 面包屑＋头部（图标／名称）＋页面级动作（安装／更新／已安装；已安装时给「在任务中启用」开关＝
// 本机启停）＋正文（摘要＋内容预览＋版本历史）；顶部信息栏固定，正文区独立滚动。
// 市场条目与本机已装条目同页呈现：市场条目给版本内容预览，本机独有条目（自定义导入）给本地安装内容。

import { DownloadOutlined } from "@ant-design/icons";
import { XMarkdown } from "@ant-design/x-markdown";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App as AntdApp, Button, Segmented, Skeleton, Switch, Typography } from "antd";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { capabilityOriginLabel } from "../copy/labels";
import { formatDateTime } from "../format/datetime";
import { stripFrontmatter } from "../format/frontmatter";
import { isUpdateAvailable } from "../format/capabilityVersion";
import {
  hooksPluginBody,
  useCapabilityMarket,
  useCapabilityVersionContent,
  useInstalledCapabilities,
  type CapabilityMarketItem,
  type InstalledCapabilityDetail,
} from "../queries/capabilities";
import { useAuthStore } from "../authStore";
import { accountKey } from "../queries/keys";
import { CapabilityAssetIcon, capabilityIconKey } from "../components/CapabilityIcon";
import type { CapabilityKindKey } from "../components/CapabilityKindTabs";
import { CardTitleButton } from "../components/ui/CardTitleButton";
import { markdownPreviewConfig, markdownStreaming } from "./chat/markdownConfig";
import ConnectorAuthorizationModal, {
  STATUS_LABEL,
  statusText,
  type SecretConnectorRow,
  type SecretKeyRow,
  type SecretStatus,
} from "./settings/ConnectorAuthorizationModal";

const KIND_LABEL: Record<string, string> = {
  plugin: "插件",
  skill: "技能",
  connector: "连接器",
  command: "命令",
  agent: "子代理",
  cli: "命令行工具",
  hooks: "hooks",
};

/** 凭证状态着色（与授权弹窗三态同义）。 */
const SECRET_STATUS_COLOR: Record<SecretStatus, string> = {
  missing: "warning",
  configured: "success",
  invalid: "error",
};

/** 制品摘要短码：完整 hash 展示前 12 位。 */
function shortDigest(value: string): string {
  return value.length > 12 ? `${value.slice(0, 12)}…` : value;
}

/** 入口 JSON 解析（connector.json/plugin.json；非法 JSON 回退 null，由调用方按原文展示）。 */
function parseEntryJson(content: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** JSON 内对象数组读取（过滤非对象元素）。 */
function readObjectArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is Record<string, unknown> =>
      typeof item === "object" && item !== null && !Array.isArray(item));
}

/** name→key_ref 映射读取（connector.json env_key_refs/headers_key_refs）。 */
function readStringMap(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return result;
}

/** 截断提示（入口文件超 256KB 上限时由服务端置 truncated）。 */
function TruncatedHint() {
  return <Typography.Text type="secondary">内容超过展示上限，已截断展示。</Typography.Text>;
}

/** 连接器凭证键（市场入口结构化）：只呈键名/用途/key_ref，零凭证值。 */
function ConnectorEntryView({ entry, truncated }: {
  entry: Record<string, unknown>;
  truncated: boolean;
}) {
  const declared = readObjectArray(entry.credential_keys);
  const keyRefs = {
    ...readStringMap(entry.env_key_refs),
    ...readStringMap(entry.headers_key_refs),
  };
  const rows = declared.length > 0
    ? declared.map((key) => ({
      name: typeof key.name === "string" ? key.name : "",
      description: typeof key.description === "string" ? key.description : "",
      optional: key.isRequired !== true,
      secret: key.isSecret === true,
      keyRef: typeof key.name === "string" ? keyRefs[key.name] ?? "" : "",
    }))
    : Object.entries(keyRefs).map(([name, keyRef]) => ({
      name, description: "", optional: false, secret: false, keyRef,
    }));
  return (
    <section aria-label="连接器凭证键">
      {rows.length === 0 ? (
        <Typography.Text type="secondary">该连接器未声明凭证键。</Typography.Text>
      ) : (
        <ul /* style-dynamic：内容列表缩进 */ style={{ margin: 0, paddingLeft: 18 }}>
          {rows.map((row, index) => (
            <li key={`${row.name}-${index}`}>
              <Typography.Text strong>{row.name !== "" ? row.name : "未命名键"}</Typography.Text>
              {row.description !== "" && (
                <> <Typography.Text type="secondary">{row.description}</Typography.Text></>
              )}
              {row.secret && (<> <Typography.Text type="secondary">· 密钥</Typography.Text></>)}
              {row.optional && (<> <Typography.Text type="secondary">· 可选</Typography.Text></>)}
              {row.keyRef !== "" && (
                <> <Typography.Text className="uw-market-mono" type="secondary">{row.keyRef}</Typography.Text></>
              )}
            </li>
          ))}
        </ul>
      )}
      {truncated && <TruncatedHint />}
    </section>
  );
}

/** 插件标准清单元信息（plugin.json 1.1.0 闭包）：展示标准字段；组件位于固定位 skills/ 与 mcp.json。 */
function PluginEntryView({ entry, truncated }: {
  entry: Record<string, unknown>;
  truncated: boolean;
}) {
  const rows: Array<{ label: string; value: string }> = [];
  const addText = (key: string, label: string) => {
    const value = entry[key];
    if (typeof value === "string" && value !== "") rows.push({ label, value });
  };
  addText("$schema", "清单规范");
  addText("name", "名称");
  addText("version", "版本");
  addText("displayName", "展示名称");
  addText("description", "描述");
  addText("license", "许可");
  addText("homepage", "主页");
  addText("repository", "仓库");
  if (Array.isArray(entry.keywords) && entry.keywords.length > 0) {
    rows.push({ label: "关键词", value: entry.keywords.map(String).join("、") });
  }
  const extensions = entry.extensions;
  if (typeof extensions === "object" && extensions !== null && !Array.isArray(extensions)
    && Object.keys(extensions).length > 0) {
    rows.push({ label: "扩展", value: JSON.stringify(extensions) });
  }
  return (
    <section aria-label="插件清单">
      {rows.length === 0 ? (
        <Typography.Text type="secondary">未声明标准清单字段。</Typography.Text>
      ) : (
        <ul /* style-dynamic：内容列表缩进 */ style={{ margin: 0, paddingLeft: 18 }}>
          {rows.map((row) => (
            <li key={row.label}>
              <Typography.Text type="secondary">{row.label}：</Typography.Text>
              <Typography.Text className="uw-market-mono">{row.value}</Typography.Text>
            </li>
          ))}
        </ul>
      )}
      <Typography.Paragraph
        type="secondary"
        /* style-dynamic：标准容器固定位说明与列表间留白 */
        style={{ margin: "8px 0 0" }}>
        标准容器组件按固定位发现：skills/ 与 mcp.json。
      </Typography.Paragraph>
      {truncated && <TruncatedHint />}
    </section>
  );
}

/** 市场版本内容预览：技能全文（Markdown）／连接器与插件入口结构化。 */
function MarketContent({ capabilityId, version, kind }: {
  capabilityId: string;
  version: string;
  kind: string;
}) {
  const content = useCapabilityVersionContent(capabilityId, version);
  if (content.isPending) {
    return (
      <div aria-busy="true" aria-label="内容加载中">
        <Skeleton active title={false} paragraph={{ rows: 4 }} />
      </div>
    );
  }
  if (content.isError || content.data === undefined) {
    return (
      <div role="alert">
        <Typography.Text type="danger">内容读取失败，请重试。</Typography.Text>{" "}
        <Button size="small" onClick={() => void content.refetch()}>重试</Button>
      </div>
    );
  }
  const data = content.data;
  if (kind === "skill") {
    return (
      <section aria-label="技能内容">
        <div className="uw-detail-md">
          <XMarkdown {...markdownPreviewConfig} content={stripFrontmatter(data.content)} streaming={markdownStreaming(false)} />
        </div>
        {data.truncated && <TruncatedHint />}
      </section>
    );
  }
  const entry = parseEntryJson(data.content);
  if (entry === null) {
    return (
      <section aria-label="能力内容">
        <pre /* style-dynamic：入口 JSON 解析失败/截断时按原文回退展示 */
          style={{ margin: 0, maxHeight: 320, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
          {data.content}
        </pre>
        {data.truncated && <TruncatedHint />}
      </section>
    );
  }
  return kind === "connector"
    ? <ConnectorEntryView entry={entry} truncated={data.truncated} />
    : <PluginEntryView entry={entry} truncated={data.truncated} />;
}

/** 本机已装内容：技能全文／连接器凭证键态／插件组件清单（零凭证值）。 */
function InstalledContent({ detail, secretRows }: {
  detail: InstalledCapabilityDetail;
  secretRows: SecretConnectorRow[];
}) {
  if (detail.kind === "connector") {
    return (
      <section aria-label="连接器凭证键">
        {detail.credential_keys.length === 0 ? (
          <Typography.Text type="secondary">该连接器未声明凭证键。</Typography.Text>
        ) : (
          <ul /* style-dynamic：内容列表缩进 */ style={{ margin: 0, paddingLeft: 18 }}>
            {detail.credential_keys.map((key) => {
              const secret = secretRows
                .flatMap((row) => row.keys)
                .find((item) => item.key_ref === key.key_ref);
              return (
                <li key={key.key_ref}>
                  <Typography.Text strong>{key.name}</Typography.Text>{" "}
                  <Typography.Text type="secondary">
                    {key.target === "header" ? "请求头" : "环境变量"}
                    {key.description !== "" ? ` · ${key.description}` : ""}
                    {key.is_required ? "" : " · 可选"}
                  </Typography.Text>{" "}
                  {secret !== undefined ? (
                    <span className={`uw-cap-status uw-cap-status-${SECRET_STATUS_COLOR[secret.status]}`}>
                      {STATUS_LABEL[secret.status]}
                    </span>
                  ) : (
                    <Typography.Text type="secondary">状态未同步</Typography.Text>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  }
  if (detail.kind === "plugin") {
    return (
      <section aria-label="插件组件">
        {detail.components.length === 0 ? (
          <Typography.Text type="secondary">该插件未声明组件。</Typography.Text>
        ) : (
          <ul /* style-dynamic：内容列表缩进 */ style={{ margin: 0, paddingLeft: 18 }}>
            {detail.components.map((component, index) => {
              const binding = component.binding === true || component.capability_id === "";
              const componentName = component.display_name
                || component.name
                || component.capability_id
                || component.path
                || component.kind;
              return (
                <li key={component.path ?? component.capability_id ?? `${component.kind}-${index}`}>
                  <span className="uw-cap-row-installed">{binding ? "插件绑定" : "共享提取"}</span>{" "}
                  {KIND_LABEL[component.kind] ?? component.kind}{" "}
                  {!binding && component.capability_id !== "" ? (
                    <Link to={`/capabilities/${component.kind}/${encodeURIComponent(component.capability_id)}`}>
                      {componentName}
                    </Link>
                  ) : (
                    <span>{componentName}</span>
                  )}{" "}
                  · v{component.version}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  }
  return (
    <section aria-label="技能内容">
      <div className="uw-detail-md">
        <XMarkdown {...markdownPreviewConfig} content={stripFrontmatter(detail.content.text)} streaming={markdownStreaming(false)} />
      </div>
      {detail.content.truncated && <TruncatedHint />}
    </section>
  );
}

interface PluginHooksBodyView {
  events: {
    event: string;
    handlers: { command: string; args: string[]; extensions: Record<string, unknown> }[];
  }[];
  skipped: string[];
}

function parsePluginHooksBody(body: Record<string, unknown>): PluginHooksBodyView {
  const events = Array.isArray(body.events)
    ? body.events.flatMap((entry): PluginHooksBodyView["events"] => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
      const event = entry as Record<string, unknown>;
      if (typeof event.event !== "string" || event.event === "") return [];
      const handlers = Array.isArray(event.handlers)
        ? event.handlers.flatMap((h): PluginHooksBodyView["events"][number]["handlers"] => {
          if (typeof h !== "object" || h === null || Array.isArray(h)) return [];
          const handler = h as Record<string, unknown>;
          if (typeof handler.command !== "string") return [];
          const args = Array.isArray(handler.args)
            ? handler.args.filter((a): a is string => typeof a === "string")
            : [];
          const extensions = typeof handler.extensions === "object"
            && handler.extensions !== null && !Array.isArray(handler.extensions)
            ? handler.extensions as Record<string, unknown>
            : {};
          return [{ command: handler.command, args, extensions }];
        })
        : [];
      return [{ event: event.event, handlers }];
    })
    : [];
  const skipped = Array.isArray(body.skipped)
    ? body.skipped.filter((s): s is string => typeof s === "string")
    : [];
  return { events, skipped };
}

/** 插件 hooks 组件只读预览（§3.20.8；正文经 GET /v1/capabilities/{plugin_id}/hooks，无写面）。 */
function PluginHooksPreview({ pluginId }: { pluginId: string }) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const query = useQuery({
    queryKey: accountKey(accountId, "capability-hooks-body", pluginId),
    queryFn: async (): Promise<PluginHooksBodyView> => {
      const result = await hooksPluginBody(pluginId);
      return parsePluginHooksBody(result.body);
    },
  });
  if (query.isPending) {
    return <Skeleton active title={false} paragraph={{ rows: 2 }} />;
  }
  if (query.isError || query.data === undefined) {
    return <Typography.Text type="secondary">Hooks 预览读取失败。</Typography.Text>;
  }
  const { events, skipped } = query.data;
  if (events.length === 0 && skipped.length === 0) return null;
  return (
    <section className="uw-detail-section" aria-label="Hooks 预览">
      <h2 className="uw-detail-section-title">Hooks</h2>
      {events.map((entry) => (
        <div key={entry.event} className="uw-detail-hooks-group">
          <h3 className="uw-detail-hooks-event">{entry.event}</h3>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {entry.handlers.map((handler, index) => (
              <li key={index}>
                <code>{handler.command}</code>
                {handler.args.length > 0 && <span> {handler.args.join(" ")}</span>}
                {Object.keys(handler.extensions).length > 0 && (
                  <span> · {JSON.stringify(handler.extensions)}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {skipped.length > 0 && (
        <Typography.Text type="secondary">未生效：{skipped.join("；")}</Typography.Text>
      )}
    </section>
  );
}

export default function CapabilityDetailPage() {
  // antd App 容器提供主题化反馈（与市场发现页同口径：静态 message 不吃主题 context）
  return (
    <AntdApp component={false}>
      <CapabilityDetailView />
    </AntdApp>
  );
}

function CapabilityDetailView() {
  const { kind = "plugin", id = "" } = useParams();
  const [searchParams] = useSearchParams();
  const spaceId = searchParams.get("space_id");
  const capabilityId = decodeURIComponent(id);
  const navigate = useNavigate();
  // 类型页签以路由参数为准（未知类型回落插件）
  const kindKey: CapabilityKindKey =
    kind === "skill" || kind === "connector" || kind === "plugin" ? kind : "plugin";
  const kindLabel = KIND_LABEL[kindKey] ?? "能力";
  const { message, modal } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const [installing, setInstalling] = useState(false);
  // 内容预览版本选择（默认最新；列表刷新后旧选择退役则回退最新）
  const [previewVersion, setPreviewVersion] = useState<string | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [secretRows, setSecretRows] = useState<SecretConnectorRow[]>([]);
  const [detail, setDetail] = useState<InstalledCapabilityDetail | null>(null);
  const [detailFailed, setDetailFailed] = useState(false);
  const [detailReload, setDetailReload] = useState(0);
  const market = useCapabilityMarket(kind);
  const installed = useInstalledCapabilities();
  const items = (market.data?.body.items ?? []) as CapabilityMarketItem[];
  const installedRows = (installed.data?.body.capabilities ?? []) as Array<{
    capability_id: string;
    kind: string;
    version: string;
    origin: string;
    enabled?: boolean;
    name?: string | null;
    display_name?: string | null;
  }>;
  const item = items.find((row) => row.capability_id === capabilityId);
  const installedRow = installedRows.find((row) => row.capability_id === capabilityId);

  // 连接器授权三态（与「我的能力」同源口径；只读键名与状态，永不回显值）
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const result = await window.uwork.capabilities.secrets.list(null);
        if (alive && result.status === 200) {
          setSecretRows((result.body.connectors ?? []) as SecretConnectorRow[]);
        }
      } catch {
        // 授权声明读取失败：不阻断详情页，页面只展示市场与本机信息
      }
    })();
    return () => {
      alive = false;
    };
  }, [capabilityId]);

  // 本机独有条目（如自定义导入）读内核详情；市场条目走版本内容预览
  useEffect(() => {
    if (item !== undefined || installedRow === undefined) {
      setDetail(null);
      setDetailFailed(false);
      return;
    }
    let alive = true;
    setDetailFailed(false);
    void (async () => {
      try {
        const result = await window.uwork.capabilities.detail(capabilityId);
        if (!alive) return;
        if (result.status !== 200) {
          setDetailFailed(true);
          return;
        }
        setDetail(result.body as unknown as InstalledCapabilityDetail);
      } catch {
        if (alive) setDetailFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [capabilityId, item, installedRow, detailReload]);

  const invalidate = () => void queryClient.invalidateQueries({
    queryKey: accountKey(accountId, "capabilities-installed"),
  });
  const rollback = (version: string) => {
    modal.confirm({
      title: `回滚到 v${version}`,
      content: "将以该版本内容生成新版本并替换当前安装，确认回滚？",
      okText: "回滚",
      cancelText: "取消",
      onOk: async () => {
        try {
          const result = await window.uwork.capabilities.rollback(capabilityId, version);
          if (result.status === 200) {
            message.success(`已回滚到 v${version}`);
            invalidate();
            setDetailReload((value) => value + 1);
          } else {
            const detailMessage = (result.body as { detail?: unknown }).detail;
            message.error(typeof detailMessage === "string" ? detailMessage : "回滚失败，请重试");
          }
        } catch {
          message.error("回滚失败，请稍后重试");
        }
      },
    });
  };
  const installedVersion = installedRow?.version;
  const latestVersion = item?.versions[0]?.version;
  const selectedVersion = previewVersion !== null
    && item !== undefined
    && item.versions.some((version) => version.version === previewVersion)
    ? previewVersion
    : latestVersion;
  const canUpdate = installedRow !== undefined && isUpdateAvailable(installedVersion, latestVersion);
  const authStatus = kind === "connector"
    ? statusText(secretRows.filter((row) => row.capability_id === capabilityId))
    : null;
  const secretKeys: SecretKeyRow[] = useMemo(
    () => secretRows.flatMap((row) => row.keys),
    [secretRows],
  );

  const install = async () => {
    if (item === undefined) return;
    const version = item.versions[0]?.version;
    if (version === undefined) return;
    setInstalling(true);
    try {
      const result = await window.uwork.capabilities.install({
        capability_id: item.capability_id,
        version,
        archive_sha256: item.versions[0]?.archive_sha256,
      });
      if (result.status === 200) {
        message.success(`${canUpdate ? "已更新" : "已安装"} ${item.display_name}`);
        invalidate();
      } else {
        message.error("安装失败，请重试");
      }
    } catch {
      message.error("安装失败，请检查网络后重试");
    } finally {
      setInstalling(false);
    }
  };

  const toggleEnabled = async (enabled: boolean) => {
    const result = await window.uwork.capabilities.setEnabled(capabilityId, enabled, spaceId);
    if (result.status === 200) {
      invalidate();
      message.success(enabled ? "已启用" : "已停用");
    } else {
      message.error("启停失败，请重试");
    }
  };

  // 标题回退链（V38）：展示名 → 声明名 → 能力 ID（不优先随机能力 ID）
  const displayName = item?.display_name
    || item?.name
    || installedRow?.display_name
    || installedRow?.name
    || capabilityId;

  return (
    <div className="uw-page uw-market-page uw-detail-page">
      <div className="uw-page-inner">
        <div className="uw-detail-path">
          <nav className="uw-detail-crumb" aria-label="路径">
            <Link className="uw-detail-crumb-link" to={`/capabilities?kind=${kindKey}`}>
              {kindLabel}
            </Link>
            <span className="uw-detail-crumb-sep" aria-hidden="true">/</span>
            <span className="uw-detail-crumb-current">{displayName}</span>
          </nav>
          {installedRow !== undefined && (
            <label className="uw-detail-toggle">
              <Switch
                size="small"
                checked={installedRow.enabled !== false}
                aria-label="在任务中启用"
                onChange={(checked) => void toggleEnabled(checked)}
              />
              <span>在任务中启用</span>
            </label>
          )}
        </div>

        <header className="uw-detail-head">
          <div className="uw-detail-head-main">
            <CapabilityAssetIcon
              className="uw-market-card-icon uw-detail-icon"
              iconKey={item === undefined ? null : capabilityIconKey(item)}
              kind={kind}
              sourceType={item?.source_type ?? null}
            />
            <div className="uw-detail-head-text">
              <h1 className="uw-detail-title">{displayName}</h1>
            </div>
          </div>
          <div className="uw-detail-head-actions">
            {item !== undefined && (
              canUpdate ? (
                <Button type="primary" loading={installing} onClick={() => void install()}>
                  更新
                </Button>
              ) : installedRow === undefined ? (
                <Button type="primary" size="small" loading={installing} icon={<DownloadOutlined aria-hidden />} onClick={() => void install()}>
                  安装
                </Button>
              ) : (
                <Button disabled>已安装</Button>
              )
            )}
          </div>
        </header>

        <div className="uw-detail-body">
          {item?.summary !== undefined && item.summary !== "" && (
            <section className="uw-detail-section" aria-label="简介">
              <Typography.Paragraph className="uw-detail-summary">{item.summary}</Typography.Paragraph>
            </section>
          )}

          {kind === "connector" && installedRow !== undefined && (
            <section className="uw-detail-section" aria-label="授权状态">
              <div className="uw-detail-section-head">
                <h2 className="uw-detail-section-title">授权状态</h2>
                {secretKeys.some((key) => key.key_ref !== "") && (
                  <Button size="small" onClick={() => setAuthOpen(true)}>授权</Button>
                )}
              </div>
              <Typography.Text type="secondary">
                {authStatus ?? "状态未同步"}；凭证只存本机安全存储，永不回显值。
              </Typography.Text>
            </section>
          )}

          <section className="uw-detail-section" aria-label="内容预览">
            <h2 className="uw-detail-section-title">内容预览</h2>
            {item !== undefined && selectedVersion !== undefined ? (
              <>
                {item.versions.length > 1 && (
                  <Segmented
                    aria-label="内容预览版本"
                    size="small"
                    value={selectedVersion}
                    onChange={(value) => setPreviewVersion(String(value))}
                    options={item.versions.map((version) => ({
                      label: `v${version.version}`,
                      value: version.version,
                    }))}
                  />
                )}
                <MarketContent capabilityId={capabilityId} version={selectedVersion} kind={kind} />
              </>
            ) : installedRow !== undefined ? (
              detailFailed ? (
                <div role="alert">
                  <Typography.Text type="danger">内容读取失败，请重试。</Typography.Text>
                </div>
              ) : detail === null ? (
                <div aria-busy="true" aria-label="内容加载中">
                  <Skeleton active title={false} paragraph={{ rows: 4 }} />
                </div>
              ) : (
                <InstalledContent detail={detail} secretRows={secretRows} />
              )
            ) : (
              <Typography.Text type="secondary">该能力暂无可预览的内容。</Typography.Text>
            )}
          </section>

          {detail !== null && detail.kind === "plugin" && (
            <PluginHooksPreview pluginId={capabilityId} />
          )}

          {detail !== null && item === undefined && (detail.versions?.length ?? 0) > 0 && (
            <section className="uw-detail-section" aria-label="版本历史">
              <h2 className="uw-detail-section-title">版本历史</h2>
              <ul className="uw-market-versions">
                {detail.versions?.map((version) => (
                  <li key={version} className="uw-market-version">
                    <div className="uw-market-version-head">
                      <span className="uw-market-version-tag">v{version}</span>
                      {version === detail.version ? (
                        <span className="uw-market-version-time">当前版本</span>
                      ) : (
                        <Button size="small" onClick={() => rollback(version)}>回滚到此版</Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {item !== undefined && item.versions.length > 0 && (
            <section className="uw-detail-section" aria-label="版本历史">
              <h2 className="uw-detail-section-title">版本历史</h2>
              <ul className="uw-market-versions">
                {item.versions.map((version) => (
                  <li key={version.version} className="uw-market-version">
                    <div className="uw-market-version-head">
                      <span className="uw-market-version-tag">v{version.version}</span>
                      <span className="uw-market-version-time">
                        {version.published_at != null
                          ? formatDateTime(version.published_at)
                          : "未记录发布时间"}
                      </span>
                    </div>
                    <div className="uw-market-version-meta">
                      <span>
                        制品摘要 SHA-256 ·{" "}
                        <span className="uw-market-mono">{shortDigest(version.archive_sha256)}</span>
                      </span>
                      <span>{version.signature != null && version.signature !== "" ? "签名已下发" : "未签名"}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {item !== undefined && (
            <section className="uw-detail-section" aria-label="来源信息">
              <h2 className="uw-detail-section-title">来源信息</h2>
              <dl className="uw-market-facts">
                <div className="uw-market-fact">
                  <dt>来源</dt>
                  <dd>{item.source_type ? capabilityOriginLabel(item.source_type) : "能力市场"}</dd>
                </div>
                {item.source_license != null && item.source_license !== "" && (
                  <div className="uw-market-fact"><dt>许可</dt><dd>{item.source_license}</dd></div>
                )}
                {item.source_url != null && item.source_url !== "" && (
                  <div className="uw-market-fact">
                    <dt>来源地址</dt>
                    <dd className="uw-market-mono">{item.source_url}</dd>
                  </div>
                )}
                {item.last_synced_at != null && item.last_synced_at !== "" && (
                  <div className="uw-market-fact">
                    <dt>最近同步</dt>
                    <dd>{formatDateTime(item.last_synced_at)}</dd>
                  </div>
                )}
              </dl>
            </section>
          )}
        </div>

        <ConnectorAuthorizationModal
          capabilityId={capabilityId}
          displayName={displayName}
          open={authOpen}
          onClose={() => setAuthOpen(false)}
          onChanged={() => {
            void (async () => {
              const result = await window.uwork.capabilities.secrets.list(null);
              if (result.status === 200) {
                setSecretRows((result.body.connectors ?? []) as SecretConnectorRow[]);
              }
            })();
          }}
        />
      </div>
    </div>
  );
}