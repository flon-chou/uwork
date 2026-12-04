import {SearchOutlined} from '@ant-design/icons';
import {useQuery} from '@tanstack/react-query';
import {Alert, Button, Input, Pagination, theme} from 'antd';
import {useState} from 'react';
import {useSearchParams} from 'react-router';
import {
  listCapabilities,
  type Capability,
  type CapabilityKind,
  type CapabilityStatus,
} from '@/api/catalog';
import {ApiRequestError, formatApiError} from '@/api/http';
import CapabilityCategoryRail from '@/components/capability/CapabilityCategoryRail';
import MarketScroll from '@/components/market/MarketScroll';
import MarketSegmented from '@/components/market/MarketSegmented';
import MarketSkeleton from '@/components/market/MarketSkeleton';
import {useThemeMode} from '@/theme/ThemeProvider';
import {CapabilityCard, CapabilityNewCard} from './CapabilityCards';
import CapabilityCreateChooser from './CapabilityCreateChooser';
import CapabilityDetailDrawer from './CapabilityDetailDrawer';
import {capabilityMeta, capabilityTab, type CapabilityTab} from './capabilityMeta';
import VersionUploadWizard from '../catalog/VersionUploadWizard';

const STATUS_OPTIONS = [
  {label: '全部', value: 'all'},
  {label: '草稿', value: 'draft'},
  {label: '已发布', value: 'published'},
  {label: '已下架', value: 'retired'},
];
const SOURCE_OPTIONS = [
  {label: '全部', value: 'all'},
  {label: '手动', value: 'manual'},
  {label: 'SkillHub', value: 'skillhub'},
  {label: '魔搭', value: 'modelscope'},
  {label: 'MCP', value: 'mcp'},
  {label: 'OpenAPI', value: 'openapi'},
];
const SORT_OPTIONS = [
  {label: '最新', value: 'latest'},
  {label: '名称', value: 'name'},
];
/** URL 筛选键命名空间（三 Tab 各持一套，互不串扰；§7.4）。 */
const URL_NAMESPACE: Record<CapabilityTab, string> = {
  plugins: 'pl_',
  skills: 'sk_',
  connectors: 'cn_',
};
const PAGE_SIZE = 20;

function failureText(cause: unknown, fallback: string) {
  const failure = formatApiError(cause, fallback);
  const metadata = [failure.code, failure.traceId ? `trace_id: ${failure.traceId}` : undefined]
    .filter(Boolean);
  return `${failure.detail}${metadata.length ? `（${metadata.join('，')}）` : ''}`;
}

/** 仅网络错误（status 0）与 5xx 给重试；4xx 重试无意义，不提供按钮。 */
function isRetryable(cause: unknown) {
  if (!(cause instanceof ApiRequestError)) {
    return true;
  }
  return cause.problem.status === 0 || cause.problem.status >= 500;
}

export default function CapabilityPanel({kind}: {kind: CapabilityKind}) {
  const {resolved} = useThemeMode();
  const {token} = theme.useToken();
  const [searchParams, setSearchParams] = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // D-3：向导需要能力现值回显图标与展示字段（上传后在保存面按需 PUT info）
  const [uploadFor, setUploadFor] = useState<Capability | null>(null);
  const meta = capabilityMeta(kind);
  const ns = URL_NAMESPACE[capabilityTab(kind)];
  const keyword = searchParams.get(`${ns}q`) ?? '';
  const rawStatus = searchParams.get(`${ns}status`);
  const status: CapabilityStatus | undefined =
    rawStatus === 'draft' || rawStatus === 'published' || rawStatus === 'retired'
      ? rawStatus
      : undefined;
  const source = searchParams.get(`${ns}source`) ?? 'all';
  const category = searchParams.get(`${ns}category`);
  const sort = searchParams.get(`${ns}sort`) === 'name' ? 'name' : 'latest';
  const rawPage = Number(searchParams.get(`${ns}page`) ?? '0');
  const page = Number.isFinite(rawPage) ? Math.max(0, Math.trunc(rawPage)) : 0;
  const list = useQuery({
    queryKey: ['capabilities', kind, status ?? '', keyword, source, category ?? '', sort, page],
    queryFn: () => listCapabilities(kind, status, page, PAGE_SIZE, {
      keyword: keyword.trim() || undefined,
      source: source === 'all' ? undefined : source,
      category: category ?? undefined,
      // 排序仅技能 Tab 暴露（§7.4）；默认 latest 由服务端兜底，不占 URL
      sort: kind === 'skill' ? sort : undefined,
    }),
  });
  const selected = list.data?.items.find(item => item.capability_id === selectedId) ?? null;
  const updateParams = (key: string, value?: string | null) => {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      const full = ns + key;
      if (!value || value === 'all') next.delete(full);
      else next.set(full, value);
      if (key !== 'page') next.delete(ns + 'page');
      return next;
    }, {replace: true});
  };
  const filtersActive = Boolean(keyword || status || source !== 'all' || category);
  const clearFilters = () => {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      ['q', 'status', 'source', 'category', 'page'].forEach(key => next.delete(ns + key));
      return next;
    }, {replace: true});
  };
  const refresh = () => list.refetch();

  return (
    <div className="mk-panel" data-mk-theme={resolved}>
      <CapabilityCategoryRail
        kind={kind}
        value={category}
        onChange={code => updateParams('category', code)}
      />
      <div className="mk-main">
        <div className="mk-toolbar" role="search" aria-label="筛选与排序">
          <Input
            className="mk-search"
            allowClear
            aria-label="搜索名称 / 描述"
            prefix={<SearchOutlined />}
            placeholder="搜索名称 / 描述…"
            value={keyword}
            onChange={event => updateParams('q', event.target.value)}
          />
          <MarketSegmented
            ariaLabel="来源筛选"
            value={source}
            onChange={value => updateParams('source', value)}
            options={SOURCE_OPTIONS}
          />
          <MarketSegmented
            ariaLabel="状态筛选"
            value={status ?? 'all'}
            onChange={value => updateParams('status', value)}
            options={STATUS_OPTIONS}
          />
          {kind === 'skill' && (
            <MarketSegmented
              ariaLabel="排序"
              value={sort}
              onChange={value => updateParams('sort', value)}
              options={SORT_OPTIONS}
            />
          )}
        </div>
        <MarketScroll label="能力列表">
          {list.isError ? (
            <Alert
              type="error"
              showIcon
              title={failureText(list.error, `${meta.label}列表加载失败，请稍后重试`)}
              action={isRetryable(list.error) ? <Button onClick={refresh}>重试</Button> : undefined}
            />
          ) : list.isLoading ? (
            <MarketSkeleton count={4} />
          ) : (
            <>
              <div className="mk-grid">
                <CapabilityNewCard kind={kind} onClick={() => setCreateOpen(true)} />
                {(list.data?.items ?? []).map(capability => (
                  <CapabilityCard
                    key={capability.capability_id}
                    capability={capability}
                    onOpen={item => setSelectedId(item.capability_id)}
                    onUpload={item => setUploadFor(item)}
                    onChanged={refresh}
                  />
                ))}
                {(list.data?.items ?? []).length === 0 && (
                  // 空态（D2）：保留新建卡，空目录/筛选无结果均收为栅格内一行弱提示（不叠整行虚线区）
                  <div
                    role="status"
                    style={{
                      gridColumn: '1 / -1',
                      display: 'flex',
                      alignItems: 'center',
                      gap: token.marginSM,
                      color: 'var(--mk-text-tertiary)',
                      fontSize: token.fontSizeSM,
                      padding: `${token.paddingSM}px 0`,
                    }}>
                    <span>
                      {filtersActive
                        ? `无匹配的${meta.label}，调整关键词或筛选条件后重试`
                        : `暂无${meta.label}；点击上方虚线卡片${meta.createLabel}，发布后在此展示`}
                    </span>
                    {filtersActive && (
                      <Button size="small" onClick={clearFilters}>清除筛选</Button>
                    )}
                  </div>
                )}
              </div>
              {(list.data?.total ?? 0) > PAGE_SIZE && (
                <Pagination
                  className="mk-pagination"
                  current={page + 1}
                  pageSize={PAGE_SIZE}
                  total={list.data?.total ?? 0}
                  showSizeChanger={false}
                  onChange={nextPage => updateParams('page', nextPage === 1 ? undefined : String(nextPage - 1))}
                />
              )}
            </>
          )}
        </MarketScroll>
      </div>
      <CapabilityCreateChooser
        kind={kind}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          void refresh();
        }}
      />
      <CapabilityDetailDrawer
        capability={selected}
        open={selected !== null}
        onClose={() => setSelectedId(null)}
        onChanged={refresh}
        onUpload={capability => setUploadFor(capability)}
      />
      <VersionUploadWizard
        open={uploadFor !== null}
        capabilityId={uploadFor?.capability_id ?? null}
        capability={uploadFor}
        kindLabel={meta.label}
        onCancel={() => setUploadFor(null)}
        onDone={() => {
          setUploadFor(null);
          refresh();
        }}
      />
    </div>
  );
}