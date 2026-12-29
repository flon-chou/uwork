// 能力市场发现页（2026-12-25 版式整改轮）：
// 三类型 Tab ＋ Hero ＋ 分类 chips ＋ 分区行式列表（最新上架／各分类分区）＋「查看更多」；
// 行内动作矩阵＝安装／更新／已安装／组织未授权；详情跳独立整页（/capabilities/:kind/:id）。

import { DownloadOutlined, PlusOutlined, ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import { App as AntdApp, Button, Input, Skeleton } from "antd";
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  useCapabilityMarket,
  useCapabilityMarketCategories,
  useInstalledCapabilities,
  type CapabilityMarketCategory,
  type CapabilityMarketItem,
} from "../queries/capabilities";
import { useOrgMe } from "../queries/identity";
import { CardTitleButton } from "../components/ui/CardTitleButton";
import {
  CAPABILITY_KINDS,
  CapabilityKindTabs,
  type CapabilityKindKey,
} from "../components/CapabilityKindTabs";
import { CapabilityAssetIcon, capabilityIconKey } from "../components/CapabilityIcon";
import { CapabilityRow } from "../components/CapabilityRow";
import { isUpdateAvailable } from "../format/capabilityVersion";
import ConnectorRegisterModal from "./settings/ConnectorRegisterModal";

export { capabilityIconKey };

interface InstalledItem {
  capability_id: string;
  kind: string;
  version: string;
  origin: string;
  status: string;
}

type KindKey = CapabilityKindKey;

const KINDS = CAPABILITY_KINDS;

/** 每个分区默认条数（超出给「查看更多」展开）。 */
const SECTION_LIMIT = 6;

/** 市场分区（最新上架／分类分区／未分类）。 */
interface MarketSection {
  key: string;
  label: string;
  items: CapabilityMarketItem[];
}

/** 安装失败的可重试原因（不透传服务端原文，client-ui §6.3）。 */
function installFailureMessage(status: number): string {
  if (status === 401) return "登录已失效，请重新登录";
  if (status === 403) return "组织未授权，请联系管理员";
  if (status === 404) return "能力不存在或已下架";
  if (status >= 500) return "服务暂不可用，请稍后重试";
  return "安装失败，请重试";
}

/** 最新上架排序依据（版本发布时间倒序；无发布时间的排后）。 */
function publishedAtOf(item: CapabilityMarketItem): string {
  return item.versions[0]?.published_at ?? "";
}

export default function Capabilities() {
  // antd App 容器提供主题化反馈（D10c：静态 message 不吃主题 context）
  return (
    <AntdApp component={false}>
      <CapabilitiesView />
    </AntdApp>
  );
}

function CapabilitiesView() {
  const { message } = AntdApp.useApp();
  const navigate = useNavigate();
  // 类型取自 URL 参数（?kind=）：详情页页签与外部深链可直接落到某一类型
  const [searchParams, setSearchParams] = useSearchParams();
  const kindParam = searchParams.get("kind");
  const kind: KindKey = kindParam === "skill" || kindParam === "connector" || kindParam === "plugin"
    ? kindParam
    : "plugin";
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [installing, setInstalling] = useState<string | null>(null);
  const [registerOpen, setRegisterOpen] = useState(false);
  const market = useCapabilityMarket(kind);
  const categories = useCapabilityMarketCategories(kind);
  const installed = useInstalledCapabilities();
  const org = useOrgMe();
  const kindMeta = KINDS.find((item) => item.key === kind) ?? KINDS[0];
  const keyword = search.trim().toLowerCase();
  const items = (market.data?.body.items ?? []) as CapabilityMarketItem[];
  const categoryRows = (categories.data?.body.categories ?? []) as CapabilityMarketCategory[];
  const installedItems = (installed.data?.body.capabilities ?? []) as InstalledItem[];
  const installedOf = (id: string) =>
    installedItems.find((item) => item.capability_id === id && item.status === "installed");
  const orgBody = org.data?.body as
    { organization?: { status?: string } | null; allowed_capability_ids?: string[] } | undefined;
  const unauthorized = (id: string) =>
    orgBody?.organization?.status === "active"
    && orgBody.allowed_capability_ids != null
    && !orgBody.allowed_capability_ids.includes(id);
  const labelOfCategory = (code: string | null | undefined): string => {
    if (code === null || code === undefined || code === "") return "未分类";
    return categoryRows.find((row) => row.code === code)?.label ?? code;
  };
  // 分类字典为空（如插件／连接器无分类）或 category_code 未命中字典时收敛为未分类，
  // 避免未分类条目只落「最新上架」导致的分区错位
  const effectiveCategory = (code: string | null | undefined): string | null => {
    if (code === null || code === undefined || code === "") return null;
    return categoryRows.some((row) => row.code === code) ? code : null;
  };

  const filtered = useMemo(() => items.filter((item) => {
    if (keyword === "") return true;
    const haystack = [
      item.display_name,
      item.summary ?? "",
      item.publisher,
      labelOfCategory(effectiveCategory(item.category_code)),
    ].join(" ").toLowerCase();
    return haystack.includes(keyword);
  }), [items, keyword, categoryRows]);

  const sections = useMemo<MarketSection[]>(() => {
    if (category !== null) {
      const scoped = filtered.filter((item) => effectiveCategory(item.category_code) === category);
      return scoped.length === 0
        ? []
        : [{
          key: category,
          label: labelOfCategory(category),
          items: scoped,
        }];
    }
    const result: MarketSection[] = [];
    // 最新上架只收已归类条目：未分类条目只进「未分类」分区，避免同一条目在两处分区重复
    const latest = [...filtered]
      .filter((item) => effectiveCategory(item.category_code) !== null)
      .sort((left, right) => publishedAtOf(right).localeCompare(publishedAtOf(left)))
      .slice(0, SECTION_LIMIT);
    if (latest.length > 0) {
      result.push({ key: "latest", label: "最新上架", items: latest });
    }
    for (const row of categoryRows) {
      const scoped = filtered.filter((item) => effectiveCategory(item.category_code) === row.code);
      if (scoped.length > 0) {
        result.push({ key: row.code, label: row.label, items: scoped });
      }
    }
    const uncategorized = filtered.filter(
      (item) => effectiveCategory(item.category_code) === null);
    if (uncategorized.length > 0) {
      result.push({ key: "uncategorized", label: "未分类", items: uncategorized });
    }
    return result;
  }, [category, categoryRows, filtered]);

  const install = async (item: CapabilityMarketItem, updating: boolean) => {
    const version = item.versions[0]?.version;
    if (version === undefined) return;
    setInstalling(item.capability_id);
    try {
      const result = await window.uwork.capabilities.install({
        capability_id: item.capability_id,
        version,
        archive_sha256: item.versions[0]?.archive_sha256,
      });
      if (result.status === 200) {
        message.success(`${updating ? "已更新" : "已安装"} ${item.display_name}`);
        await installed.refetch();
      } else {
        message.error(installFailureMessage(result.status));
      }
    } catch {
      message.error("安装失败，请检查网络后重试");
    } finally {
      setInstalling(null);
    }
  };

  const openDetail = (item: CapabilityMarketItem) =>
    navigate(`/capabilities/${item.kind}/${encodeURIComponent(item.capability_id)}`);

  const refresh = () => {
    void market.refetch();
    void categories.refetch();
  };

  const toggleExpanded = (key: string) => {
    setExpanded((current) =>
      current.includes(key)
        ? current.filter((item) => item !== key)
        : [...current, key]);
  };

  const actionsFor = (item: CapabilityMarketItem) => {
    const existing = installedOf(item.capability_id);
    if (existing === undefined) {
      if (unauthorized(item.capability_id)) {
        return (
          <Button
            size="small"
            type="text"
            icon={<DownloadOutlined aria-hidden />}
            disabled
            title="安装需组织管理员授权"
          >
            安装
          </Button>
        );
      }
      return (
        <Button
          size="small"
          type="text"
          icon={<DownloadOutlined aria-hidden />}
          loading={installing === item.capability_id}
          onClick={() => void install(item, false)}
        >
          安装
        </Button>
      );
    }
    const latest = item.versions[0]?.version;
    if (isUpdateAvailable(existing.version, latest)) {
      return (
        <Button
          size="small"
          type="text"
          loading={installing === item.capability_id}
          onClick={() => void install(item, true)}
        >
          更新
        </Button>
      );
    }
    // 已安装且为市场最新：名称旁给「已安装」标记，行尾不再给按钮（与参考版式一致）
    return undefined;
  };

  const keywordActive = keyword !== "";
  const openAdd = () => {
    if (kind === "connector") {
      setRegisterOpen(true);
      return;
    }
    navigate(`/settings/capabilities?import=1&kind=${kind}`);
  };
  return (
    <div className="uw-page uw-market-page">
      <div className="uw-page-inner">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">能力市场</h1>
            <p className="uw-page-sub">插件 · 技能 · 连接器</p>
          </div>
          <div className="uw-page-head-actions">
            <Link className="uw-page-link" to="/settings/capabilities">我的能力</Link>
            <Button
              type="primary"
              icon={<PlusOutlined aria-hidden />}
              onClick={openAdd}
            >
              添加{kindMeta.label}
            </Button>
          </div>
        </div>

        <div className="uw-market-bar">
          <CapabilityKindTabs
            kind={kind}
            onSelect={(next) => {
              setSearchParams({kind: next});
              setCategory(null);
              setExpanded([]);
            }}
          />
          <div className="uw-market-bar-actions">
            <Button
              icon={<ReloadOutlined aria-hidden />}
              aria-label="刷新能力市场"
              onClick={refresh}
            />
            <Input
              className="uw-market-search"
              aria-label="搜索能力"
              prefix={<SearchOutlined aria-hidden />}
              allowClear
              placeholder="搜索名称、说明或标签"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
        </div>

        {categoryRows.length > 0 && (
          <div className="uw-market-chips" role="group" aria-label="按分类筛选">
            <button
              type="button"
              className={`uw-market-filter-chip${category === null ? " uw-market-filter-chip-active" : ""}`}
              aria-pressed={category === null}
              onClick={() => setCategory(null)}
            >
              全部
            </button>
            {categoryRows.map((row) => (
              <button
                key={row.code}
                type="button"
                className={`uw-market-filter-chip${category === row.code ? " uw-market-filter-chip-active" : ""}`}
                aria-pressed={category === row.code}
                onClick={() => {
                  setCategory(category === row.code ? null : row.code);
                  setExpanded([]);
                }}
              >
                {row.label}
              </button>
            ))}
          </div>
        )}

        {market.isPending ? (
          <div className="uw-market-sections" role="status" aria-label="能力市场加载中">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="uw-market-skeleton" />
            ))}
          </div>
        ) : market.isError ? (
          <div className="uw-market-alert" role="alert">
            <div className="uw-market-alert-text">
              <span className="uw-market-alert-title">能力市场读取失败</span>
              <span className="uw-market-alert-desc">请检查网络连接后重试。</span>
            </div>
            <Button size="small" onClick={() => void market.refetch()}>重试</Button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="uw-market-zone">
            <span>{keywordActive ? "没有匹配的能力" : "能力市场暂无可用能力"}</span>
            {keywordActive && (
              <button type="button" className="uw-market-zone-action" onClick={() => setSearch("")}>
                清除搜索
              </button>
            )}
          </div>
        ) : (
          <div className="uw-market-sections">
            {sections.map((section) => {
              const isExpanded = expanded.includes(section.key);
              const visible = isExpanded ? section.items : section.items.slice(0, SECTION_LIMIT);
              return (
                <section key={section.key} className="uw-market-section" aria-label={section.label}>
                  {/* 只有一个分区且为未分类时不加分区标题：直接平铺条目，避免多余层级 */}
                  {(sections.length > 1 || section.key !== "uncategorized") && (
                    <h2 className="uw-market-section-title">{section.label}</h2>
                  )}
                  <div className="uw-market-rows">
                    {visible.map((item) => (
                      <CapabilityRow
                        key={item.capability_id}
                        testId="market-card"
                        icon={
                          <CapabilityAssetIcon
                            className="uw-market-card-icon"
                            iconKey={capabilityIconKey(item)}
                            kind={item.kind}
                            sourceType={item.source_type ?? null}
                          />
                        }
                        title={(
                          <>
                            <CardTitleButton onClick={() => openDetail(item)}>
                              {item.display_name}
                            </CardTitleButton>
                            {installedOf(item.capability_id) !== undefined && (
                              <span className="uw-cap-row-installed">已安装</span>
                            )}
                          </>
                        )}
                        description={item.summary ?? "无摘要"}
                        actions={actionsFor(item)}
                      />
                    ))}
                  </div>
                  {section.items.length > SECTION_LIMIT && (
                    <button
                      type="button"
                      className="uw-market-more"
                      onClick={() => toggleExpanded(section.key)}
                    >
                      {isExpanded ? "收起" : "查看更多"}
                    </button>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
      <ConnectorRegisterModal
        open={registerOpen}
        onClose={() => setRegisterOpen(false)}
        onRegistered={() => { void installed.refetch(); }}
      />
    </div>
  );
}