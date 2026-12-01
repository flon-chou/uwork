import {Alert, Button, Checkbox, Collapse, Empty, Input, Modal, Pagination, Spin, Tag, Typography, theme} from 'antd';
import {App} from 'antd';
import {useQuery} from '@tanstack/react-query';
import {useState} from 'react';
import {
  previewExternalSkill,
  searchExternalSkills,
  syncExternalSkills,
  type ExternalSkillItem,
  type ExternalSyncResultItem,
} from '@/api/catalog';
import {capabilityErrorText} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import McpRegisterModal from './McpRegisterModal';
import ModelscopeMcpImportModal from './ModelscopeMcpImportModal';

/**
 * 第三方目录与导入（§3.17）：技能目录为单层 Modal＋行内预览（Collapse 展开），不叠 Drawer；
 * 连接器侧注册 MCP 与魔搭导入由专用弹窗承载（McpRegisterModal／ModelscopeMcpImportModal）。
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
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [results, setResults] = useState<ExternalSyncResultItem[] | null>(null);
  const [busy, setBusy] = useState(false);

  const skillsSource = mode === 'skills-skillhub' ? 'skillhub' : 'modelscope';

  const directory = useQuery({
    queryKey: ['external-market', mode, keyword, page],
    enabled: open && results === null,
    queryFn: () => searchExternalSkills(skillsSource, keyword, page),
    retry: false,
  });

  const items: ExternalSkillItem[] = directory.data?.items ?? [];
  const total = directory.data?.total ?? 0;

  const refresh = () => {
    setSelected([]);
    setResults(null);
    setPage(1);
    void directory.refetch();
  };

  const runImport = async (externalIds: string[]) => {
    setBusy(true);
    try {
      const outcome = await syncExternalSkills(
        skillsSource,
        externalIds.map(externalId => ({external_id: externalId})),
        newIdempotencyKey(),
      );
      setResults(outcome.items);
    } catch (cause) {
      const failure = formatApiError(cause, '同步失败，请重试');
      message.error(`${failure.detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'skills-skillhub' ? 'SkillHub 技能目录' : '魔搭技能目录';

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
            <Empty description="无匹配条目" />
          ) : (
            <>
              <Checkbox.Group
                style={{display: 'block'}}
                value={selected}
                onChange={values => setSelected(values.map(String))}>
                {items.map(item => (
                  <div
                    key={item.external_id}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: token.marginSM,
                      paddingBlock: token.marginXS,
                    }}>
                    <Checkbox value={item.external_id} aria-label={item.display_name}>
                      <span />
                    </Checkbox>
                    <div style={{minWidth: 0, flex: 1}}>
                      <Typography.Text strong>
                        {item.display_name}
                        {item.exists && <Tag style={{marginLeft: token.marginXS}}>已存在</Tag>}
                      </Typography.Text>
                      <div>
                        <Typography.Text type="secondary">
                          {`${item.publisher ?? ''}${item.license ? ` · ${item.license}` : ''}`}
                        </Typography.Text>
                      </div>
                      <Collapse
                        ghost
                        activeKey={previewKey === item.external_id ? [item.external_id] : []}
                        onChange={() => setPreviewKey(
                          previewKey === item.external_id ? null : item.external_id)}
                        items={[{
                          key: item.external_id,
                          label: '行内预览',
                          children: (
                            <InlinePreview
                              source={skillsSource}
                              externalId={item.external_id}
                            />
                          ),
                        }]}
                      />
                    </div>
                  </div>
                ))}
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
                同步所选为草稿
              </Button>
            </>
          )}
        </>
      )}
    </Modal>
  );
}

/** 行内预览（Collapse 展开；SKILL.md 原文仅以纯文本展示，不渲染 HTML、前端不执行）。 */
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
      <Typography.Text type="warning">
        {formatApiError(preview.error, '预览加载失败').detail}
      </Typography.Text>
    );
  }
  return (
    <div style={{whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto'}}>
      <Typography.Text style={{fontSize: token.fontSizeSM}}>
        {preview.data?.skill_md ?? '（无 SKILL.md）'}
      </Typography.Text>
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
