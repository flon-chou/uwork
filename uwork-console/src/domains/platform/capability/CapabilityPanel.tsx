import {SearchOutlined} from '@ant-design/icons';
import {useQuery} from '@tanstack/react-query';
import {Alert, Button, Empty, Flex, Input, Pagination, Segmented, Skeleton, theme} from 'antd';
import {useState, type CSSProperties} from 'react';
import {useSearchParams} from 'react-router';
import {
  listCapabilities,
  type CapabilityKind,
  type CapabilityStatus,
} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import CapabilityCategoryRail from '@/components/capability/CapabilityCategoryRail';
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

export default function CapabilityPanel({kind}: {kind: CapabilityKind}) {
  const {token} = theme.useToken();
  const [searchParams, setSearchParams] = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [uploadFor, setUploadFor] = useState<string | null>(null);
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
  const gridStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(300px, 100%), 1fr))',
    gap: token.marginMD,
  };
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
    <Flex gap={token.marginMD} align="flex-start">
      <CapabilityCategoryRail
        kind={kind}
        value={category}
        onChange={code => updateParams('category', code)}
      />
      <div style={{minWidth: 0, flex: 1}}>
        <Flex wrap gap={token.marginSM} align="center" style={{marginBottom: token.marginMD}}>
          <Input
            allowClear
            aria-label="搜索名称 / 描述"
            prefix={<SearchOutlined style={{color: token.colorTextTertiary}} />}
            placeholder="搜索名称 / 描述…"
            value={keyword}
            onChange={event => updateParams('q', event.target.value)}
            style={{width: token.controlHeightLG * 7}}
          />
          <Segmented
            aria-label="来源筛选"
            value={source}
            onChange={value => updateParams('source', String(value))}
            options={SOURCE_OPTIONS}
          />
          <Segmented
            aria-label="状态筛选"
            value={status ?? 'all'}
            onChange={value => updateParams('status', String(value))}
            options={STATUS_OPTIONS}
          />
          {kind === 'skill' && (
            <Segmented
              aria-label="排序"
              value={sort}
              onChange={value => updateParams('sort', String(value))}
              options={SORT_OPTIONS}
            />
          )}
        </Flex>
        {list.isError ? (
          <Alert
            type="error"
            showIcon
            title={failureText(list.error, `${meta.label}列表加载失败，请稍后重试`)}
            action={<Button onClick={refresh}>重试</Button>}
          />
        ) : list.isLoading ? (
          <div style={gridStyle}>
            {Array.from({length: 4}, (_, index) => (
              <Skeleton.Node key={index} active style={{width: '100%', aspectRatio: '16 / 9'}} />
            ))}
          </div>
        ) : (
          <>
            <div style={gridStyle}>
              <CapabilityNewCard kind={kind} onClick={() => setCreateOpen(true)} />
              {(list.data?.items ?? []).map(capability => (
                <CapabilityCard
                  key={capability.capability_id}
                  capability={capability}
                  onOpen={item => setSelectedId(item.capability_id)}
                  onUpload={item => setUploadFor(item.capability_id)}
                  onChanged={refresh}
                />
              ))}
              {(list.data?.items ?? []).length === 0 && filtersActive && (
                <Empty
                  description={`无匹配的${meta.label}`}
                  style={{gridColumn: '1 / -1'}}>
                  <Button onClick={clearFilters}>清除筛选</Button>
                </Empty>
              )}
            </div>
            {(list.data?.total ?? 0) > PAGE_SIZE && (
              <Pagination
                align="end"
                current={page + 1}
                pageSize={PAGE_SIZE}
                total={list.data?.total ?? 0}
                showSizeChanger={false}
                onChange={nextPage => updateParams('page', nextPage === 1 ? undefined : String(nextPage - 1))}
                style={{marginTop: token.marginMD}}
              />
            )}
          </>
        )}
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
        onUpload={capability => setUploadFor(capability.capability_id)}
      />
      <VersionUploadWizard
        open={uploadFor !== null}
        capabilityId={uploadFor}
        kindLabel={meta.label}
        onCancel={() => setUploadFor(null)}
        onDone={() => {
          setUploadFor(null);
          refresh();
        }}
      />
    </Flex>
  );
}