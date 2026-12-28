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
  Tooltip,
  theme,
} from 'antd';
import {useQuery} from '@tanstack/react-query';
import {useState, type ReactNode} from 'react';
import {
  capabilityErrorText,
  previewExternalSkill,
  publishVersion,
  searchExternalSkills,
  syncExternalSkills,
  type ExternalSkillItem,
  type ExternalSyncResultItem,
} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import CategorySelect from '@/components/capability/CategorySelect';
import ConfirmChange from '@/components/ConfirmChange';
import MarketChip from '@/components/market/MarketChip';
import CapabilityIcon from '@/components/CapabilityIcon';
import {useThemeMode} from '@/theme/ThemeProvider';
import McpRegisterModal from './McpRegisterModal';
import ModelscopeMcpImportModal from './ModelscopeMcpImportModal';
import '@/theme/market.css';

/**
 * 第三方目录与导入（§3.17 / §7.4）：技能目录为单层 Modal＋行内预览（详情展开净化纯文本），不叠 Drawer；
 * browse→settings（批次分类单选）→done 逐项结果三态；同步默认落草稿，结果页「发布所选」逐项发布
 * （ConfirmChange 二次确认，失败项不动）。连接器侧注册 MCP 与魔搭导入由专用弹窗承载。
 */
export type ExternalMarketMode = 'skills-skillhub' | 'skills-modelscope' | 'modelscope-mcp' | 'manual-mcp';

/** 幂等键：同批一次点击一个键（RFC 4122；旧浏览器回落时间基）。 */
function newIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const PAGE_SIZE = 20;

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

export default function ExternalMarketModal({
  mode,
  open,
  onClose,
}: {
  mode: ExternalMarketMode;
  open: boolean;
  onClose: () => void;
}) {
  // 连接器段由专用弹窗承载（§3.17 import/mcp 与 modelscope/import）
  if (mode === 'manual-mcp') {
    return <McpRegisterModal open={open} onClose={onClose} />;
  }
  if (mode === 'modelscope-mcp') {
    return <ModelscopeMcpImportModal open={open} onClose={onClose} />;
  }
  return <SkillDirectoryModal mode={mode} open={open} onClose={onClose} />;
}

type Step = 'browse' | 'settings' | 'done';

function SkillDirectoryModal({
  mode,
  open,
  onClose,
}: {
  mode: 'skills-skillhub' | 'skills-modelscope';
  open: boolean;
  onClose: () => void;
}) {
  const {token} = theme.useToken();
  const {message} = App.useApp();
  const surface = useMarketModalSurface();
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('browse');
  const [category, setCategory] = useState<string | null>(null);
  const [results, setResults] = useState<ExternalSyncResultItem[] | null>(null);
  const [publishState, setPublishState] = useState<Record<string, 'published' | 'failed'>>({});
  const [publishConfirmOpen, setPublishConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const skillsSource = mode === 'skills-skillhub' ? 'skillhub' : 'modelscope';

  const directory = useQuery({
    queryKey: ['external-market', mode, keyword, page],
    enabled: open && step === 'browse',
    queryFn: () => searchExternalSkills(skillsSource, keyword, page),
    retry: false,
  });

  const items: ExternalSkillItem[] = directory.data?.items ?? [];
  const total = directory.data?.total ?? 0;

  const reset = () => {
    setSelected([]);
    setResults(null);
    setPublishState({});
    setStep('browse');
    setCategory(null);
    setPage(1);
    void directory.refetch();
  };

  const runImport = async () => {
    setBusy(true);
    try {
      const outcome = await syncExternalSkills(
        skillsSource,
        selected.map(externalId => ({external_id: externalId})),
        newIdempotencyKey(),
        category ? [category] : [],
      );
      setResults(outcome.items);
      setPublishState({});
      setStep('done');
    } catch (cause) {
      const failure = formatApiError(cause, '同步失败，请重试');
      message.error(`${failure.detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  /** 发布所选：仅对同步成功且未发布的项逐项发版；失败项保持草稿原状。 */
  const publishSelected = async () => {
    const targets = (results ?? []).filter(item =>
      item.status === 'succeeded'
      && item.capability_id
      && item.version
      && (item.result === undefined
        || item.result === 'created' || item.result === 'version_added')
      && publishState[item.external_id] !== 'published');
    const next = {...publishState};
    let succeeded = 0;
    let failed = 0;
    for (const item of targets) {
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
    setPublishConfirmOpen(false);
    if (failed === 0) {
      message.success(`已发布 ${succeeded} 项`);
    } else {
      message.warning(`发布完成：${succeeded} 项成功，${failed} 项失败（失败项保持草稿，可重试）`);
    }
  };

  const title = mode === 'skills-skillhub' ? 'SkillHub 技能目录' : '魔搭技能目录';
  // 只有产生新版本的结果可发布；refreshed/unchanged 无新版本
  const hasNewVersion = (item: ExternalSyncResultItem) =>
    item.result === undefined || item.result === 'created' || item.result === 'version_added';
  const publishTargets = (results ?? []).filter(item =>
    item.status === 'succeeded'
    && item.capability_id
    && item.version
    && hasNewVersion(item)
    && publishState[item.external_id] !== 'published');

  return (
    <Modal
      open={open}
      title={title}
      footer={null}
      onCancel={onClose}
      width={880}
      destroyOnHidden
      centered={surface.centered}
      modalRender={surface.modalRender}
      styles={surface.styles}>
      {step === 'done' && results !== null ? (
        <ImportResults
          results={results}
          publishState={publishState}
          publishCount={publishTargets.length}
          onPublish={() => setPublishConfirmOpen(true)}
          onBack={reset}
          onClose={onClose}
        />
      ) : step === 'settings' ? (
        <>
          <section style={{marginBottom: token.marginMD}}>
            <Alert
              type="info"
              showIcon
              title={`已选 ${selected.length} 项，导入/更新后默认存为草稿（不会直接上架）`}
              description="已导入条目按上游版本更新：有新版本则新增草稿版本，无新版本时刷新图标等元数据（不覆盖展示名称/分类）。批次分类仅对新导入项生效；产生新版本的结果可在结果页一键发布。"
            />
            <Flex align="center" gap={token.marginSM} style={{marginTop: token.marginMD}}>
              <span style={{flexShrink: 0, color: 'var(--mk-text-secondary)', fontSize: token.fontSize}}>
                能力类别
              </span>
              <div style={{flex: 1}}>
                <CategorySelect kind="skill" value={category} onChange={setCategory} />
              </div>
            </Flex>
          </section>
          <Flex justify="flex-end" gap={token.marginSM}>
            <Button onClick={() => setStep('browse')}>返回目录</Button>
            <Button type="primary" loading={busy} onClick={() => void runImport()}>
              同步或更新所选（草稿）
            </Button>
          </Flex>
        </>
      ) : (
        <>
          <Input.Search
            aria-label="搜索外部目录"
            placeholder="搜索外部技能"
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
              title={formatApiError(directory.error, '外部目录加载失败，请稍后重试').detail}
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
                <div
                  className="mk-scroll"
                  style={{maxHeight: '46vh', overflowY: 'auto'}}>
                  <Checkbox.Group
                    style={{display: 'block', width: '100%'}}
                    value={selected}
                    onChange={values => setSelected(values.map(String))}>
                    {items.map(item => (
                      <DirectoryRow
                        key={item.external_id}
                        item={item}
                        source={skillsSource}
                        expanded={previewKey === item.external_id}
                        onTogglePreview={() => setPreviewKey(
                          previewKey === item.external_id ? null : item.external_id)}
                      />
                    ))}
                  </Checkbox.Group>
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
              <Flex justify="flex-end" gap={token.marginSM}>
                <Button onClick={onClose}>取消</Button>
                <Tooltip title={selected.length === 0 ? '请先选择至少一个条目' : undefined}>
                  <span>
                    <Button
                      type="primary"
                      disabled={selected.length === 0 || busy}
                      onClick={() => setStep('settings')}>
                      下一步：导入设置
                    </Button>
                  </span>
                </Tooltip>
              </Flex>
            </>
          )}
        </>
      )}
      <ConfirmChange
        open={publishConfirmOpen}
        title={`发布所选 ${publishTargets.length} 项`}
        impact={[
          '逐项调用版本发布端点（扫描＋Ed25519 签名通过才发布），发布后版本不可变。',
          '发布成功后能力在市场可见；同步失败项与未选项保持草稿原状。',
        ]}
        confirmText="发布所选"
        onConfirm={publishSelected}
        onCancel={() => setPublishConfirmOpen(false)}
      />
    </Modal>
  );
}

/** 目录行：图标砖＋可读名（ID 小字次要）＋标签 chips＋两行描述＋元信息行（详情展开净化预览）。 */
function DirectoryRow({
  item,
  source,
  expanded,
  onTogglePreview,
}: {
  item: ExternalSkillItem;
  source: 'skillhub' | 'modelscope';
  expanded: boolean;
  onTogglePreview: () => void;
}) {
  const {token} = theme.useToken();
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
        value={item.external_id}
        aria-label={item.display_name}
        style={{marginTop: token.marginXXS}}
      />
      {/* 图标单源（UI-15）：浏览直显上游直链；加载失败回退技能类型图标 */}
      <CapabilityIcon
        iconKey={item.icon_key}
        remoteUrl={item.icon_url}
        kind="skill"
        size={36}
        className="mk-icon-tile"
      />
      <div style={{minWidth: 0, flex: 1}}>
        <div style={{display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: token.marginXS}}>
          <span
            title={item.display_name}
            style={{
              minWidth: 0,
              overflow: 'hidden',
              color: 'var(--mk-text-primary)',
              fontSize: token.fontSize,
              fontWeight: token.fontWeightStrong,
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}>
            {item.display_name}
          </span>
          {item.version && <MarketChip tone="muted">v{item.version}</MarketChip>}
          {item.license && <MarketChip tone="neutral">{item.license}</MarketChip>}
          {item.exists && <MarketChip tone="neutral">已导入（可更新）</MarketChip>}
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
          <span>@{item.publisher ?? '未知来源'}</span>
          <span>·</span>
          <span>{item.external_id}</span>
          <span>·</span>
          <span>下载 {item.downloads ?? 0}</span>
          <Button type="link" size="small" aria-expanded={expanded} onClick={onTogglePreview}>
            {expanded ? '收起' : '详情'}
          </Button>
        </div>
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
            <InlinePreview source={source} externalId={item.external_id} />
          </div>
        )}
      </div>
    </div>
  );
}

/** 行内预览（SKILL.md 原文仅以纯文本展示，不渲染 HTML、前端不执行）。 */
function InlinePreview({source, externalId}: {source: 'skillhub' | 'modelscope'; externalId: string}) {
  const {token} = theme.useToken();
  const preview = useQuery({
    queryKey: ['external-skill-preview', source, externalId],
    queryFn: () => previewExternalSkill(source, externalId),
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
        {preview.data?.skill_md ?? '（无 SKILL.md）'}
      </span>
    </div>
  );
}

/** 逐项结果标签（D2）：created/version_added/refreshed/unchanged 可读呈现。 */
function syncResultChip(item: ExternalSyncResultItem): {
  text: string;
  tone: 'success' | 'primary' | 'neutral';
} {
  switch (item.result) {
    case 'created':
      return {text: '已导入', tone: 'success'};
    case 'version_added':
      return {text: '已更新（新版本）', tone: 'success'};
    case 'refreshed':
      return {text: '已刷新', tone: 'primary'};
    case 'unchanged':
      return {text: '无变化', tone: 'neutral'};
    default:
      return {text: '成功', tone: 'success'};
  }
}

/** 逐项结果（§3.17：success/error/warning；已成功草稿保留）＋结果页一键发布。 */
function ImportResults({
  results,
  publishState,
  publishCount,
  onPublish,
  onBack,
  onClose,
}: {
  results: ExternalSyncResultItem[];
  publishState: Record<string, 'published' | 'failed'>;
  publishCount: number;
  onPublish: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const {token} = theme.useToken();
  return (
    <>
      <Alert
        type={results.some(item => item.status === 'failed') ? 'warning' : 'success'}
        showIcon
        title={`完成：${results.filter(item => item.status === 'succeeded').length} 项成功，`
          + `${results.filter(item => item.status === 'failed').length} 项失败（新建/更新为草稿，`
          + `刷新项仅更新元数据；默认未发布）`}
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
                  {item.warning && (
                    <span style={{color: 'var(--mk-warning-fg)', fontSize: token.fontSizeSM}}>
                      {item.warning}
                    </span>
                  )}
                  {publishState[item.external_id] === 'published' && (
                    <MarketChip tone="success">已发布</MarketChip>
                  )}
                  {publishState[item.external_id] === 'failed' && (
                    <MarketChip tone="error">发布失败</MarketChip>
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
        <Tooltip title={publishCount === 0 ? '仅产生新版本的结果可发布，当前无可发布项' : undefined}>
          <span>
            <Button
              type="primary"
              danger
              disabled={publishCount === 0}
              onClick={onPublish}>
              发布所选{publishCount > 0 ? `（${publishCount}）` : ''}
            </Button>
          </span>
        </Tooltip>
        <Button onClick={onClose}>完成</Button>
      </Flex>
    </>
  );
}