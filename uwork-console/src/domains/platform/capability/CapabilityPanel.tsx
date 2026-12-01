import {useQuery} from '@tanstack/react-query';
import {Alert, Button, Empty, Flex, Pagination, Segmented, Skeleton, theme} from 'antd';
import {useState, type CSSProperties} from 'react';
import {useSearchParams} from 'react-router';
import {
  listCapabilities,
  type CapabilityKind,
  type CapabilityStatus,
} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import {CapabilityCard, CapabilityNewCard} from './CapabilityCards';
import CapabilityCreateChooser from './CapabilityCreateChooser';
import CapabilityDetailDrawer from './CapabilityDetailDrawer';
import {capabilityMeta} from './capabilityMeta';
import VersionUploadWizard from '../catalog/VersionUploadWizard';

const STATUS_OPTIONS = [
  {label: '全部', value: 'all'},
  {label: '草稿', value: 'draft'},
  {label: '已发布', value: 'published'},
  {label: '已退役', value: 'retired'},
];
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
  const rawStatus = searchParams.get('status');
  const status: CapabilityStatus | undefined =
    rawStatus === 'draft' || rawStatus === 'published' || rawStatus === 'retired'
      ? rawStatus
      : undefined;
  const rawPage = Number(searchParams.get('page') ?? '0');
  const page = Number.isFinite(rawPage) ? Math.max(0, Math.trunc(rawPage)) : 0;
  const list = useQuery({
    queryKey: ['capabilities', kind, status ?? '', page],
    queryFn: () => listCapabilities(kind, status, page, PAGE_SIZE),
  });
  const selected = list.data?.items.find(item => item.capability_id === selectedId) ?? null;
  const gridStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(300px, 100%), 1fr))',
    gap: token.marginMD,
  };
  const updateParams = (key: string, value?: string) => {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (!value || value === 'all') next.delete(key);
      else next.set(key, value);
      if (key === 'status') next.delete('page');
      return next;
    }, {replace: true});
  };
  const clearFilters = () => updateParams('status');
  const refresh = () => list.refetch();

  return (
    <>
      <Flex wrap gap={token.marginSM} style={{marginBottom: token.marginMD}}>
        <Segmented
          aria-label="状态筛选"
          value={status ?? 'all'}
          onChange={value => updateParams('status', String(value))}
          options={STATUS_OPTIONS}
        />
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
              />
            ))}
            {(list.data?.items ?? []).length === 0 && status && (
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
    </>
  );
}
