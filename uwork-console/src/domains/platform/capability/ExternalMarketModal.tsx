import {Alert, Button, Checkbox, Collapse, Empty, Flex, Input, Modal, Pagination, Spin, Tag, Typography, theme} from 'antd';
import {App} from 'antd';
import {useQuery} from '@tanstack/react-query';
import {useState} from 'react';
import {
  previewExternalSkill,
  publishVersion,
  searchExternalSkills,
  syncExternalSkills,
  type ExternalSkillItem,
  type ExternalSyncResultItem,
} from '@/api/catalog';
import {capabilityErrorText} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import CategorySelect from '@/components/capability/CategorySelect';
import ConfirmChange from '@/components/ConfirmChange';
import McpRegisterModal from './McpRegisterModal';
import ModelscopeMcpImportModal from './ModelscopeMcpImportModal';

/**
 * 第三方目录与导入（§3.17 / §7.4）：技能目录为单层 Modal＋行内预览（Collapse 展开），不叠 Drawer；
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
  const publishTargets = (results ?? []).filter(item =>
    item.status === 'succeeded'
    && item.capability_id
    && item.version
    && publishState[item.external_id] !== 'published');

  return (
    <Modal
      open={open}
      title={title}
      footer={null}
      onCancel={onClose}
      width={760}
      destroyOnHidden>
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
          <Alert
            type="info"
            showIcon
            title={`已选 ${selected.length} 项，导入后默认存为草稿（不会直接上架）`}
            description="批次分类单选，整批先校验再对成功项落库；导入完成后可在结果页一键发布。"
          />
          <Flex align="center" gap={token.marginSM} style={{marginTop: token.marginMD}}>
            <Typography.Text type="secondary" style={{flexShrink: 0}}>
              能力类别
            </Typography.Text>
            <div style={{flex: 1}}>
              <CategorySelect kind="skill" value={category} onChange={setCategory} />
            </div>
          </Flex>
          <Flex justify="flex-end" gap={token.marginSM} style={{marginTop: token.marginMD}}>
            <Button onClick={() => setStep('browse')}>返回目录</Button>
            <Button type="primary" loading={busy} onClick={() => void runImport()}>
              同步所选为草稿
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
                    <Checkbox
                      value={item.external_id}
                      disabled={item.exists}
                      aria-label={item.display_name}>
                      <span />
                    </Checkbox>
                    <div style={{minWidth: 0, flex: 1}}>
                      <Typography.Text strong>
                        {item.display_name}
                        {item.exists && <Tag style={{marginLeft: token.marginXS}}>已存在（禁选）</Tag>}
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
                onClick={() => setStep('settings')}
                style={{marginTop: token.marginMD}}>
                下一步：导入设置
              </Button>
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
  return (
    <>
      <Alert
        type={results.some(item => item.status === 'failed') ? 'warning' : 'success'}
        showIcon
        title={`完成：${results.filter(item => item.status === 'succeeded').length} 项成功，`
          + `${results.filter(item => item.status === 'failed').length} 项失败（已成功草稿保留，`
          + `默认未发布）`}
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
                {publishState[item.external_id] === 'published' && (
                  <Tag color="success" style={{marginLeft: 8}}>已发布</Tag>
                )}
                {publishState[item.external_id] === 'failed' && (
                  <Tag color="error" style={{marginLeft: 8}}>发布失败</Tag>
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
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onBack}>返回目录</Button>
        <Button
          type="primary"
          danger
          disabled={publishCount === 0}
          onClick={onPublish}>
          发布所选{publishCount > 0 ? `（${publishCount}）` : ''}
        </Button>
        <Button onClick={onClose}>完成</Button>
      </Flex>
    </>
  );
}