import {
  Alert,
  App,
  Button,
  Checkbox,
  Flex,
  Input,
  Modal,
  Pagination,
  Spin,
  theme,
  Tooltip,
} from 'antd';
import {useQuery} from '@tanstack/react-query';
import {useState, type ReactNode} from 'react';
import {
  capabilityErrorText,
  importExternalMcp,
  previewExternalMcp,
  publishVersion,
  searchExternalMcp,
  type ExternalMcpItem,
  type ExternalSyncResultItem,
} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import CategorySelect from '@/components/capability/CategorySelect';
import ConfirmChange from '@/components/ConfirmChange';
import MarketChip from '@/components/market/MarketChip';
import CapabilityIcon from '@/components/CapabilityIcon';
import {useThemeMode} from '@/theme/ThemeProvider';
import '@/theme/market.css';

/**
 * 从魔搭导入 MCP（§3.17 modelscope/import；§7.4 第三方目录口径）：
 * 服务端代理搜索（前端不直连外部域名），多选后逐项导入为草稿。
 * hosted-only（config_available=false）禁选并说明原因；已导入条目可再次选择执行刷新（2026-12-04 D2）；
 * EnvSchema 键只渲染为「待授权键名」chips——平台不收集任何密钥值，密钥由客户端 OS 钥匙串授权；
 * 批次分类 CategorySelect 单选；Readme 行内预览以纯文本展示（不渲染 HTML，前端不执行）。
 */

/** 上游 dolphin 固定 30 条/页（ModelScopeMcpGateway.PAGE_SIZE），分页控件须同口径。 */
const PAGE_SIZE = 30;

/** 幂等键：同批一次点击一个键（RFC 4122；旧浏览器回落时间基）。 */
function newIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** 市场弹窗表面（WdModal 语义槽观感：bg-elevated＋1px 默认描边＋浮层影，居中落位）；
 * portal 根节点由 AntD 挂 .uwork-console（cssVar 作用域），data-mk-theme 保留为作用域标记。 */
function useMarketModalSurface() {
  const {token} = theme.useToken();
  const {resolved} = useThemeMode();
  return {
    centered: true,
    modalRender: (node: ReactNode) => <div data-mk-theme={resolved}>{node}</div>,
    styles: {
      container: {
        background: 'var(--mk-bg-elevated)',
        border: '1px solid var(--mk-border-default)',
        boxShadow: token.boxShadowSecondary,
      },
    },
  };
}

export default function ModelscopeMcpImportModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const {token} = theme.useToken();
  const {message} = App.useApp();
  const surface = useMarketModalSurface();
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<ExternalMcpItem[]>([]);
  const [categoryCode, setCategoryCode] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [results, setResults] = useState<ExternalSyncResultItem[] | null>(null);
  const [busy, setBusy] = useState(false);

  const directory = useQuery({
    queryKey: ['external-mcp', keyword, page],
    enabled: open && results === null,
    queryFn: () => searchExternalMcp(keyword, page),
    retry: false,
  });
  const items: ExternalMcpItem[] = directory.data?.items ?? [];
  const total = directory.data?.total ?? 0;

  const refresh = () => {
    setSelected([]);
    setResults(null);
    setPage(1);
    void directory.refetch();
  };

  const runImport = async (selectedItems: ExternalMcpItem[]) => {
    setBusy(true);
    try {
      // env_keys 取上游 EnvSchema 声明全集（服务端白名单校验子集）；只提交键名，零密钥值
      const payload = selectedItems.map(item => ({
        publisher: item.publisher,
        env_keys: item.env_keys ?? [],
      }));
      const outcome = await importExternalMcp(
        payload,
        newIdempotencyKey(),
        categoryCode ? [categoryCode] : [],
      );
      setResults(outcome.items);
    } catch (cause) {
      const failure = formatApiError(cause, '导入失败，请重试');
      message.error(`${failure.detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="从魔搭导入 MCP（草稿）"
      footer={null}
      onCancel={onClose}
      width={880}
      destroyOnHidden
      centered={surface.centered}
      modalRender={surface.modalRender}
      styles={surface.styles}>
      {results !== null ? (
        <ImportResults results={results} onBack={refresh} onClose={onClose} />
      ) : (
        <>
          <Input.Search
            aria-label="搜索魔搭 MCP 广场"
            placeholder="搜索魔搭 MCP 广场名称或简介"
            enterButton
            onSearch={value => {
              setKeyword(value);
              setPage(1);
              setSelected([]);
            }}
            style={{marginBottom: token.marginMD}}
          />
          {directory.isError ? (
            <Alert
              type="error"
              showIcon
              title={formatApiError(directory.error, '魔搭 MCP 广场加载失败，请稍后重试').detail}
              action={<Button onClick={() => void directory.refetch()}>重试</Button>}
            />
          ) : directory.isLoading ? (
            <div style={{textAlign: 'center', padding: token.sizeXXL}}>
              <Spin />
            </div>
          ) : items.length === 0 ? (
            <div style={{color: 'var(--mk-text-tertiary)', textAlign: 'center', padding: token.paddingLG}}>
              未找到匹配条目，请更换关键词后重试
            </div>
          ) : (
            <>
              <section style={{marginBottom: token.marginMD}}>
                <div className="mk-scroll" style={{maxHeight: '46vh', overflowY: 'auto'}}>
                  {items.map(item => {
                    const checked = selected.some(chosen => chosen.publisher === item.publisher);
                    return (
                      <DirectoryRow
                        key={item.publisher}
                        item={item}
                        checked={checked}
                        onCheckedChange={next => setSelected(previous => (
                          next
                            ? (previous.some(chosen => chosen.publisher === item.publisher)
                              ? previous
                              : [...previous, item])
                            : previous.filter(chosen => chosen.publisher !== item.publisher)
                        ))}
                        expanded={previewKey === item.publisher}
                        onTogglePreview={() => setPreviewKey(
                          previewKey === item.publisher ? null : item.publisher)}
                      />
                    );
                  })}
                </div>
                {total > PAGE_SIZE && (
                  <div className="mk-pagination">
                    <Pagination
                      current={page}
                      pageSize={PAGE_SIZE}
                      total={total}
                      showSizeChanger={false}
                      onChange={next => setPage(next)}
                    />
                  </div>
                )}
              </section>
              <section style={{marginBottom: token.marginMD}}>
                <div style={{color: 'var(--mk-text-secondary)', fontSize: token.fontSizeSM}}>
                  批次分类（仅新导入生效；可空＝未分类）
                </div>
                <CategorySelect kind="connector" value={categoryCode} onChange={setCategoryCode} />
              </section>
              <Flex justify="flex-end" gap={token.marginSM}>
                <Button onClick={onClose}>取消</Button>
                <Tooltip title={selected.length === 0 ? '请先选择至少一个可导入条目' : undefined}>
                  <span>
                    <Button
                      type="primary"
                      disabled={selected.length === 0 || busy}
                      loading={busy}
                      onClick={() => void runImport(selected)}>
                      导入或刷新所选（仅 stdio）
                    </Button>
                  </span>
                </Tooltip>
              </Flex>
            </>
          )}
        </>
      )}
    </Modal>
  );
}

/** 目录行：图标砖＋可读名＋如实 chips（stdio/算子数/需环境变量/已导入可刷新）＋两行描述＋
 * 元信息行（@来源包名 · 调用 N · 详情展开净化 Readme）。 */
function DirectoryRow({
  item,
  checked,
  onCheckedChange,
  expanded,
  onTogglePreview,
}: {
  item: ExternalMcpItem;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  expanded: boolean;
  onTogglePreview: () => void;
}) {
  const {token} = theme.useToken();
  const hostedOnly = !item.config_available;
  const disabled = hostedOnly;
  const reason = hostedOnly ? '仅托管：上游未提供本机启动配置，禁选' : '';
  const name = item.display_name ?? item.publisher;
  const envKeys = item.env_keys ?? [];
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: token.marginSM,
        paddingBlock: token.paddingSM,
        borderBottom: '1px solid var(--mk-border-subtle)',
      }}>
      <Checkbox
        checked={checked}
        onChange={event => onCheckedChange(event.target.checked)}
        disabled={disabled}
        aria-label={name}
        style={{marginTop: token.marginXXS}}
      />
      {/* 图标单源（UI-15）：魔搭 MCP 条目按连接器类型回退 */}
      <CapabilityIcon
        iconKey={item.icon_key}
        remoteUrl={item.icon_url}
        kind="connector"
        size={36}
        className="mk-icon-tile"
      />
      <div style={{minWidth: 0, flex: 1}}>
        <div style={{display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: token.marginXS}}>
          <span
            title={name}
            style={{
              minWidth: 0,
              overflow: 'hidden',
              color: 'var(--mk-text-primary)',
              fontSize: token.fontSize,
              fontWeight: token.fontWeightStrong,
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}>
            {name}
          </span>
          {item.config_available && <MarketChip tone="neutral">stdio</MarketChip>}
          {hostedOnly && <MarketChip tone="warning">仅托管</MarketChip>}
          {typeof item.tool_count === 'number' && (
            <MarketChip tone="muted">{item.tool_count} 个算子</MarketChip>
          )}
          {envKeys.length > 0 && <MarketChip tone="warning">需环境变量</MarketChip>}
          {item.exists && !hostedOnly && <MarketChip tone="neutral">已导入（可刷新）</MarketChip>}
        </div>
        <p className="mk-card-desc" title={item.summary ?? undefined}>
          {item.summary ?? '暂无简介'}
        </p>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: token.marginXXS,
            color: 'var(--mk-text-tertiary)',
            fontSize: token.fontSizeSM,
          }}>
          <span>@{item.publisher}</span>
          {item.license && (
            <>
              <span>·</span>
              <span>{item.license}</span>
            </>
          )}
          <span>·</span>
          <span>调用 {item.call_count ?? 0}</span>
          <Button type="link" size="small" aria-expanded={expanded} onClick={onTogglePreview}>
            {expanded ? '收起' : '详情'}
          </Button>
        </div>
        {reason && (
          <div style={{color: 'var(--mk-warning-fg)', fontSize: token.fontSizeSM}}>{reason}</div>
        )}
        {envKeys.length > 0 && (
          <div style={{marginTop: token.marginXXS}}>
            <Tooltip title="导入后由客户端 OS 钥匙串授权；平台不收集、不存储密钥值">
              <span style={{color: 'var(--mk-text-secondary)', fontSize: token.fontSizeSM}}>
                待授权键名：
              </span>
            </Tooltip>
            {envKeys.map(key => (
              <MarketChip key={key} tone="warning">{key}</MarketChip>
            ))}
          </div>
        )}
        {expanded && (
          <div
            style={{
              marginTop: token.marginXS,
              padding: token.paddingSM,
              background: 'var(--mk-bg-subtle)',
              borderRadius: token.borderRadius,
              maxHeight: 220,
              overflow: 'auto',
            }}>
            <ReadmePreview publisher={item.publisher} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Readme 行内预览：上游原文仅以纯文本展示（不渲染 HTML，杜绝脚本注入；前端不执行其中的命令）。 */
function ReadmePreview({publisher}: {publisher: string}) {
  const {token} = theme.useToken();
  const preview = useQuery({
    queryKey: ['external-mcp-preview', publisher],
    queryFn: () => previewExternalMcp(publisher),
    retry: false,
  });
  if (preview.isLoading) {
    return <Spin />;
  }
  if (preview.isError) {
    return (
      <span style={{color: 'var(--mk-warning-fg)', fontSize: token.fontSizeSM}}>
        {formatApiError(preview.error, '预览加载失败').detail}
      </span>
    );
  }
  return (
    <div style={{whiteSpace: 'pre-wrap'}}>
      <span style={{color: 'var(--mk-text-secondary)', fontSize: token.fontSizeSM}}>
        {preview.data?.readme ?? '（无 Readme）'}
      </span>
    </div>
  );
}

/** 逐项结果标签（D2）：created/refreshed/unchanged 可读呈现。 */
function syncResultChip(item: ExternalSyncResultItem): {
  text: string;
  tone: 'success' | 'primary' | 'neutral';
} {
  switch (item.result) {
    case 'created':
      return {text: '已导入', tone: 'success'};
    case 'refreshed':
      return {text: '已刷新', tone: 'primary'};
    case 'unchanged':
      return {text: '无变化', tone: 'neutral'};
    case 'version_added':
      return {text: '已更新（新版本）', tone: 'success'};
    default:
      return {text: '成功', tone: 'success'};
  }
}

/** 逐项结果（§3.17：success/error/warning；已成功草稿保留，单项失败不中断整批）；
 * 结果页「发布所选」与技能同步同口径：仅对产生新版本且未发布项逐项发版，失败项保持草稿。 */
function ImportResults({
  results,
  onBack,
  onClose,
}: {
  results: ExternalSyncResultItem[];
  onBack: () => void;
  onClose: () => void;
}) {
  const {token} = theme.useToken();
  const {message} = App.useApp();
  const [publishState, setPublishState] = useState<Record<string, 'published' | 'failed'>>({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const publishable = results.filter(item =>
    item.status === 'succeeded'
    && item.capability_id
    && item.version
    && (item.result === undefined
      || item.result === 'created' || item.result === 'version_added')
    && publishState[item.external_id] !== 'published');

  const publishSelected = async () => {
    setBusy(true);
    const next = {...publishState};
    let succeeded = 0;
    let failed = 0;
    for (const item of publishable) {
      try {
        await publishVersion(item.capability_id!, item.version!);
        next[item.external_id] = 'published';
        succeeded += 1;
      } catch {
        next[item.external_id] = 'failed';
        failed += 1;
      }
    }
    setPublishState(next);
    setConfirmOpen(false);
    setBusy(false);
    message.success(`发布完成：${succeeded} 项成功，${failed} 项失败（失败项保持草稿）`);
  };

  return (
    <>
      <Alert
        type={results.some(item => item.status === 'failed') ? 'warning' : 'success'}
        showIcon
        title={`完成：${results.filter(item => item.status === 'succeeded').length} 项成功，`
          + `${results.filter(item => item.status === 'failed').length} 项失败（新建/刷新结果逐项标注）`}
      />
      <section style={{marginTop: token.marginMD}}>
        <div className="mk-scroll" style={{maxHeight: '40vh', overflowY: 'auto'}}>
          {results.map(item => (
            <div
              key={item.external_id}
              style={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: token.marginXS,
                paddingBlock: token.marginXS,
                borderBottom: '1px solid var(--mk-border-subtle)',
              }}>
              <span style={{color: 'var(--mk-text-primary)', fontWeight: token.fontWeightStrong}}>
                {item.external_id}
              </span>
              {item.status === 'succeeded' ? (
                <>
                  <MarketChip tone={syncResultChip(item).tone}>{syncResultChip(item).text}</MarketChip>
                  <span style={{color: 'var(--mk-text-secondary)', fontSize: token.fontSizeSM}}>
                    {item.capability_id}{item.version ? ` · v${item.version}` : ''}
                  </span>
                  {publishState[item.external_id] === 'published' && (
                    <MarketChip tone="success">已发布</MarketChip>
                  )}
                  {publishState[item.external_id] === 'failed' && (
                    <MarketChip tone="error">发布失败</MarketChip>
                  )}
                  {item.warning && (
                    <span style={{color: 'var(--mk-warning-fg)', fontSize: token.fontSizeSM}}>
                      {item.warning}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <MarketChip tone="error">失败</MarketChip>
                  <span style={{color: 'var(--mk-text-secondary)', fontSize: token.fontSizeSM}}>
                    {capabilityErrorText(item.error_code, item.error)}
                  </span>
                </>
              )}
            </div>
          ))}
        </div>
      </section>
      <Flex justify="flex-end" gap={token.marginSM}>
        <Button onClick={onBack}>返回目录</Button>
        <Button
          type="primary"
          disabled={publishable.length === 0 || busy}
          loading={busy}
          onClick={() => setConfirmOpen(true)}>
          发布所选（{publishable.length}）
        </Button>
        <Button onClick={onClose}>完成</Button>
      </Flex>
      <ConfirmChange
        open={confirmOpen}
        title={`发布 ${publishable.length} 个连接器版本`}
        diffRows={[{field: '版本状态', before: 'draft', after: 'published'}]}
        impact={[
          '发布后市场可见、客户端可安装该版本',
          '密钥仍由客户端 OS 钥匙串授权，平台不持有凭证值',
          '同版本重复发布将被拒绝（版本不可变）',
        ]}
        onConfirm={publishSelected}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}