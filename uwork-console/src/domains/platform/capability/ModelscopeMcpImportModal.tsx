import {Alert, App, Button, Checkbox, Collapse, Empty, Input, Modal, Pagination, Spin, Tag, Tooltip, Typography, theme} from 'antd';
import {useQuery} from '@tanstack/react-query';
import {useState} from 'react';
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

/**
 * 从魔搭导入 MCP（§3.17 modelscope/import；§7.4 第三方目录口径）：
 * 服务端代理搜索（前端不直连外部域名），多选后逐项导入为草稿。
 * hosted-only（config_available=false）与已存在条目禁选并说明原因；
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

export default function ModelscopeMcpImportModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const {token} = theme.useToken();
  const {message} = App.useApp();
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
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

  const runImport = async (publishers: string[]) => {
    setBusy(true);
    try {
      // env_keys 取上游 EnvSchema 声明全集（服务端白名单校验子集）；只提交键名，零密钥值
      const payload = publishers.map(publisher => ({
        publisher,
        env_keys: items.find(item => item.publisher === publisher)?.env_keys ?? [],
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
      width={760}
      destroyOnHidden>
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
            <Empty description="无匹配条目" />
          ) : (
            <>
              <Checkbox.Group
                style={{display: 'block'}}
                value={selected}
                onChange={values => setSelected(values.map(String))}>
                {items.map(item => {
                  const hostedOnly = !item.config_available;
                  const disabled = hostedOnly || item.exists;
                  const reason = hostedOnly
                    ? '仅托管：上游未提供本机启动配置，禁选'
                    : item.exists ? '已存在同名连接器，禁选' : '';
                  const name = item.display_name ?? item.publisher;
                  return (
                    <div
                      key={item.publisher}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: token.marginSM,
                        paddingBlock: token.marginXS,
                      }}>
                      <Checkbox
                        value={item.publisher}
                        disabled={disabled}
                        aria-label={name}>
                        <span />
                      </Checkbox>
                      <div style={{minWidth: 0, flex: 1}}>
                        <Typography.Text strong>{name}</Typography.Text>
                        <Tag style={{marginLeft: token.marginXS}}>stdio</Tag>
                        {typeof item.tool_count === 'number' && (
                          <Tag style={{marginInlineEnd: 0}}>{item.tool_count} 个算子</Tag>
                        )}
                        {item.exists && !hostedOnly && (
                          <Tag style={{marginInlineEnd: 0}}>已存在</Tag>
                        )}
                        <div>
                          <Typography.Text type="secondary">
                            {item.publisher}
                            {item.summary ? ` · ${item.summary}` : ''}
                            {item.license ? ` · ${item.license}` : ''}
                          </Typography.Text>
                          {reason && (
                            <Typography.Text type="warning" style={{marginLeft: token.marginSM}}>
                              {reason}
                            </Typography.Text>
                          )}
                        </div>
                        {(item.env_keys ?? []).length > 0 && (
                          <div style={{marginTop: token.marginXXS}}>
                            <Tooltip title="导入后由客户端 OS 钥匙串授权；平台不收集、不存储密钥值">
                              <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                                待授权键名：
                              </Typography.Text>
                            </Tooltip>
                            {(item.env_keys ?? []).map(key => (
                              <Tag
                                key={key}
                                color="gold"
                                style={{fontSize: token.fontSizeSM, marginInlineEnd: token.marginXXS}}>
                                {key}
                              </Tag>
                            ))}
                          </div>
                        )}
                        <Collapse
                          ghost
                          activeKey={previewKey === item.publisher ? [item.publisher] : []}
                          onChange={() => setPreviewKey(
                            previewKey === item.publisher ? null : item.publisher)}
                          items={[{
                            key: item.publisher,
                            label: '行内预览',
                            children: <ReadmePreview publisher={item.publisher} />,
                          }]}
                        />
                      </div>
                    </div>
                  );
                })}
              </Checkbox.Group>
              {total > PAGE_SIZE && (
                <Pagination
                  current={page}
                  pageSize={PAGE_SIZE}
                  total={total}
                  showSizeChanger={false}
                  onChange={next => setPage(next)}
                  style={{marginTop: token.marginMD}}
                />
              )}
              <div style={{marginTop: token.marginMD}}>
                <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                  批次分类（可空＝未分类）
                </Typography.Text>
                <CategorySelect kind="connector" value={categoryCode} onChange={setCategoryCode} />
              </div>
              <Button
                block
                type="primary"
                disabled={selected.length === 0 || busy}
                loading={busy}
                onClick={() => void runImport(selected)}
                style={{marginTop: token.marginMD}}>
                导入所选为草稿（仅 stdio）
              </Button>
            </>
          )}
        </>
      )}
    </Modal>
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
      <Typography.Text type="warning">
        {formatApiError(preview.error, '预览加载失败').detail}
      </Typography.Text>
    );
  }
  return (
    <div style={{whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto'}}>
      <Typography.Text style={{fontSize: token.fontSizeSM}}>
        {preview.data?.readme ?? '（无 Readme）'}
      </Typography.Text>
    </div>
  );
}

/** 逐项结果（§3.17：success/error/warning；已成功草稿保留，单项失败不中断整批）；
 * 结果页「发布所选」与技能同步同口径：仅对成功且未发布项逐项发版，失败项保持草稿。 */
function ImportResults({
  results,
  onBack,
  onClose,
}: {
  results: ExternalSyncResultItem[];
  onBack: () => void;
  onClose: () => void;
}) {
  const {message} = App.useApp();
  const [publishState, setPublishState] = useState<Record<string, 'published' | 'failed'>>({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const publishable = results.filter(item =>
    item.status === 'succeeded'
    && item.capability_id
    && item.version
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
          + `${results.filter(item => item.status === 'failed').length} 项失败（已成功草稿保留）`}
      />
      <div style={{marginTop: 16}}>
        {results.map(item => (
          <div key={item.external_id} style={{marginBottom: 8}}>
            <Typography.Text strong>{item.external_id}</Typography.Text>
            {item.status === 'succeeded' ? (
              <>
                <Tag color="success" style={{marginLeft: 8}}>成功</Tag>
                <Typography.Text type="secondary">
                  {item.capability_id}{item.version ? ` · v${item.version}` : ''}
                </Typography.Text>
                {publishState[item.external_id] === 'published' && (
                  <Tag color="processing" style={{marginLeft: 8}}>已发布</Tag>
                )}
                {publishState[item.external_id] === 'failed' && (
                  <Tag color="error" style={{marginLeft: 8}}>发布失败</Tag>
                )}
                {item.warning && (
                  <Typography.Text type="warning" style={{marginLeft: 8}}>
                    {item.warning}
                  </Typography.Text>
                )}
              </>
            ) : (
              <>
                <Tag color="error" style={{marginLeft: 8}}>失败</Tag>
                <Typography.Text type="secondary">
                  {capabilityErrorText(item.error_code, item.error)}
                </Typography.Text>
              </>
            )}
          </div>
        ))}
      </div>
      <Button onClick={onBack} style={{marginRight: 8}}>返回目录</Button>
      <Button
        type="primary"
        disabled={publishable.length === 0 || busy}
        loading={busy}
        onClick={() => setConfirmOpen(true)}
        style={{marginRight: 8}}>
        发布所选（{publishable.length}）
      </Button>
      <Button onClick={onClose}>完成</Button>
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