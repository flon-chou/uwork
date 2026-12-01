import {Alert, Button, Checkbox, Collapse, Empty, Form, Input, Modal, Pagination, Segmented, Spin, Tag, Typography, theme} from 'antd';
import {App} from 'antd';
import {useQuery} from '@tanstack/react-query';
import {useState} from 'react';
import {
  importExternalMcp,
  importManualMcp,
  previewExternalMcp,
  previewExternalSkill,
  searchExternalMcp,
  searchExternalSkills,
  syncExternalSkills,
  type ExternalMcpItem,
  type ExternalSkillItem,
  type ExternalSyncResultItem,
} from '@/api/catalog';
import {capabilityErrorText} from '@/api/catalog';
import {formatApiError} from '@/api/http';

/**
 * 第三方目录与导入（T10；§3.17）：单层 Modal＋行内预览（Collapse 展开），不叠 Drawer。
 * 三种模式：技能目录（SkillHub/魔搭，多选同步）、魔搭 MCP 广场（hosted-only 禁选）、
 * 手动注册 MCP（stdio/http；只登记命令、URL 与密钥键名，零凭证值）。
 * 同步/导入请求携带 Idempotency-Key；响应逐项呈现 success/error/warning。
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

function isSkillsMode(mode: ExternalMarketMode): boolean {
  return mode === 'skills-skillhub' || mode === 'skills-modelscope';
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
  const {token} = theme.useToken();
  const {message} = App.useApp();
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [results, setResults] = useState<ExternalSyncResultItem[] | null>(null);
  const [busy, setBusy] = useState(false);

  const skillsSource = mode === 'skills-skillhub' ? 'skillhub' : 'modelscope';
  const isMcp = mode === 'modelscope-mcp';
  const isManual = mode === 'manual-mcp';

  const directory = useQuery({
    queryKey: ['external-market', mode, keyword, page],
    enabled: open && !isManual && results === null,
    queryFn: async (): Promise<{total: number; items: Array<ExternalSkillItem | ExternalMcpItem>}> =>
      isMcp
        ? await searchExternalMcp(keyword, page)
        : await searchExternalSkills(skillsSource, keyword, page),
    retry: false,
  });

  const items: Array<ExternalSkillItem | ExternalMcpItem> = directory.data?.items ?? [];
  const total = directory.data?.total ?? 0;

  const refresh = () => {
    setSelected([]);
    setResults(null);
    setPage(1);
    void directory.refetch();
  };

  const runImport = async (ids: string[]) => {
    setBusy(true);
    try {
      const key = newIdempotencyKey();
      const outcome = isMcp
        ? await importExternalMcp(
            ids.map(publisher => ({publisher})),
            key)
        : await syncExternalSkills(
            skillsSource,
            ids.map(externalId => ({external_id: externalId})),
            key);
      setResults(outcome.items);
    } catch (cause) {
      const failure = formatApiError(cause, '同步失败，请重试');
      message.error(`${failure.detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  const title = isManual
    ? '手动注册 MCP（草稿）'
    : isMcp
      ? '魔搭 MCP 广场'
      : mode === 'skills-skillhub' ? 'SkillHub 技能目录' : '魔搭技能目录';

  return (
    <Modal
      open={open}
      title={title}
      footer={null}
      onCancel={onClose}
      width={760}
      destroyOnHidden>
      {results !== null ? (
        <ImportResults results={results} onBack={refresh} onClose={onClose} />
      ) : isManual ? (
        <ManualMcpForm onDone={onClose} />
      ) : (
        <>
          <Input.Search
            aria-label="搜索外部目录"
            placeholder={isMcp ? '搜索 MCP 广场' : '搜索外部技能'}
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
            <Empty description="无匹配条目" />
          ) : (
            <>
              <Checkbox.Group
                style={{display: 'block'}}
                value={selected}
                onChange={values => setSelected(values.map(String))}>
                {items.map(item => {
                  const id = isMcp
                    ? (item as ExternalMcpItem).publisher
                    : (item as ExternalSkillItem).external_id;
                  const disabled = isMcp && !(item as ExternalMcpItem).config_available;
                  const reason = disabled ? 'hosted-only：缺权威 stdio 配置，禁选' : '';
                  const name = 'publisher' in item
                    ? (item.display_name ?? item.publisher)
                    : item.display_name;
                  return (
                    <div
                      key={id}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: token.marginSM,
                        paddingBlock: token.marginXS,
                      }}>
                      <Checkbox value={id} disabled={disabled} aria-label={name}>
                        <span />
                      </Checkbox>
                      <div style={{minWidth: 0, flex: 1}}>
                        <Typography.Text strong>
                          {name}
                          {item.exists && <Tag style={{marginLeft: token.marginXS}}>已存在</Tag>}
                          {'icon_key' in item && item.icon_key && (
                            <Tag style={{marginLeft: token.marginXS}}>icon: {item.icon_key}</Tag>
                          )}
                        </Typography.Text>
                        <div>
                          <Typography.Text type="secondary">
                            {'publisher' in item && !('external_id' in item)
                              ? (item.summary ?? '')
                              : `${item.publisher ?? ''}${item.license ? ` · ${item.license}` : ''}`}
                          </Typography.Text>
                          {reason && (
                            <Typography.Text type="warning" style={{marginLeft: token.marginSM}}>
                              {reason}
                            </Typography.Text>
                          )}
                        </div>
                        <Collapse
                          ghost
                          activeKey={previewKey === id ? [id] : []}
                          onChange={() => setPreviewKey(previewKey === id ? null : id)}
                          items={[{
                            key: id,
                            label: '行内预览',
                            children: <InlinePreview mode={mode} id={id} />,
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
              <Button
                block
                type="primary"
                disabled={selected.length === 0 || busy}
                loading={busy}
                onClick={() => void runImport(selected)}
                style={{marginTop: token.marginMD}}>
                {isMcp ? '导入所选（仅 stdio）' : '同步所选为草稿'}
              </Button>
            </>
          )}
        </>
      )}
    </Modal>
  );
}

/** 行内预览（Collapse 展开；SKILL.md/Readme 原文仅展示，前端不执行）。 */
function InlinePreview({mode, id}: {mode: ExternalMarketMode; id: string}) {
  const {token} = theme.useToken();
  const isMcp = mode === 'modelscope-mcp';
  const source = mode === 'skills-skillhub' ? 'skillhub' : 'modelscope';
  const preview = useQuery({
    queryKey: ['external-preview', mode, id],
    queryFn: async (): Promise<{readme?: string; skill_md?: string}> =>
      isMcp ? await previewExternalMcp(id) : await previewExternalSkill(source, id),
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
  const data = preview.data;
  const text = isMcp ? data?.readme ?? '（无 Readme）' : data?.skill_md ?? '（无 SKILL.md）';
  return (
    <div style={{whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto'}}>
      <Typography.Text style={{fontSize: token.fontSizeSM}}>{text}</Typography.Text>
    </div>
  );
}

/** 逐项结果（§3.17：success/error/warning；已成功草稿保留）。 */
function ImportResults({
  results,
  onBack,
  onClose,
}: {
  results: ExternalSyncResultItem[];
  onBack: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <Alert
        type={results.some(item => item.status === 'failed')
          ? 'warning'
          : 'success'}
        showIcon
        title={`完成：${results.filter(item => item.status === 'succeeded').length} 项成功，`
          + `${results.filter(item => item.status === 'failed').length} 项失败（已成功草稿保留）`}
      />
      <div style={{marginTop: 16}}>
        {results.map(item => (
          <div key={item.external_id} style={{marginBottom: 8}}>
            <Typography.Text strong>
              {item.external_id}
            </Typography.Text>
            {item.status === 'succeeded' ? (
              <>
                <Tag color="success" style={{marginLeft: 8}}>成功</Tag>
                <Typography.Text type="secondary">
                  {item.capability_id}{item.version ? ` · v${item.version}` : ''}
                </Typography.Text>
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
      <Button type="primary" onClick={onClose}>完成</Button>
    </>
  );
}

/** 手动注册 MCP：transport 分段（stdio/http）；只登记密钥键名，不接收凭证值。 */
function ManualMcpForm({onDone}: {onDone: () => void}) {
  const {message} = App.useApp();
  const [busy, setBusy] = useState(false);
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [form] = Form.useForm();

  const submit = async (values: {
    display_name: string;
    command?: string;
    url?: string;
    args?: string;
    env_keys?: string;
    header_keys?: string;
  }) => {
    setBusy(true);
    try {
      const splitKeys = (raw?: string) =>
        (raw ?? '').split(/[\s,，]+/).map(k => k.trim()).filter(Boolean);
      await importManualMcp(
        {
          transport,
          display_name: values.display_name,
          ...(transport === 'stdio'
            ? {command: values.command, args: splitKeys(values.args), env_keys: splitKeys(values.env_keys)}
            : {url: values.url, header_keys: splitKeys(values.header_keys)}),
        },
        newIdempotencyKey(),
      );
      message.success('MCP 连接器草稿已创建（key_ref 已生成；密钥走客户端钥匙串）');
      onDone();
    } catch (cause) {
      const failure = formatApiError(cause, '注册失败，请重试');
      message.error(`${failure.detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Form form={form} layout="vertical" onFinish={submit} disabled={busy}>
      <Form.Item label="传输形态">
        <Segmented
          aria-label="传输形态"
          value={transport}
          onChange={value => setTransport(value as 'stdio' | 'http')}
          options={[{label: 'stdio', value: 'stdio'}, {label: 'http', value: 'http'}]}
        />
      </Form.Item>
      <Form.Item
        name="display_name"
        label="名称"
        rules={[{required: true, message: '请输入名称'}]}>
        <Input />
      </Form.Item>
      {transport === 'stdio' ? (
        <>
          <Form.Item
            name="command"
            label="启动命令"
            rules={[{required: true, message: '请输入启动命令'}]}>
            <Input placeholder="如 npx" />
          </Form.Item>
          <Form.Item name="args" label="参数（空格分隔）">
            <Input placeholder="-y @scope/pkg" />
          </Form.Item>
          <Form.Item
            name="env_keys"
            label="环境变量键名（逗号分隔；只登记键名，值走客户端钥匙串）">
            <Input placeholder="API_KEY, OTHER_KEY" />
          </Form.Item>
        </>
      ) : (
        <>
          <Form.Item
            name="url"
            label="服务 URL"
            rules={[{required: true, message: '请输入 http/https URL'}]}>
            <Input placeholder="https://mcp.example.com/sse" />
          </Form.Item>
          <Form.Item
            name="header_keys"
            label="请求头键名（逗号分隔；只登记键名，值走客户端钥匙串）">
            <Input placeholder="AUTH_TOKEN" />
          </Form.Item>
        </>
      )}
      <Button type="primary" htmlType="submit" loading={busy}>注册为草稿</Button>
    </Form>
  );
}
