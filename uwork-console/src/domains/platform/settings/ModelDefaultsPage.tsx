// 平台默认模型设置页（console-ui.md §7.2 / ADR-034）：平台级一套记忆模型与向量模型默认项，
// 客户端只读下发；候选按模型用途筛选；状态与说明经图标悬浮/聚焦呈现，不在页面上平铺说明文字。

import {ExclamationCircleFilled, InfoCircleOutlined} from '@ant-design/icons';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Empty, Flex, Form, Select, Space, Tooltip, Typography, theme} from 'antd';
import {useEffect, useState, type ReactNode} from 'react';
import {ApiRequestError, formatApiError} from '@/api/http';
import {
  getPlatformModelDefaults,
  listAdminModels,
  updatePlatformModelDefaults,
  type AdminModel,
} from '@/api/model';
import {FormGrid} from '@/components/FormGrid';
import MetricCard from '@/components/MetricCard';
import {MetricGrid} from '@/components/MetricGrid';
import SectionTitle from '@/components/SectionTitle';
import {SaveBar, SaveBarSpacer} from '@/domains/platform/settings/SaveBar';
import {
  decisionModelCandidates,
  effectiveEmbeddingDimension,
  effectiveModelState,
  embeddingModelCandidates,
  embeddingModelsMissingDimensions,
  memoryModelCandidates,
  modelReadiness,
  rerankModelCandidates,
} from './modelDefaultCandidates';

interface DefaultsFormValues {
  memory_model_id?: string | null;
  embedding_model_id?: string | null;
  rerank_model_id?: string | null;
  decision_model_id?: string | null;
}

interface DefaultsSnapshot {
  memory_model_id: string | null;
  embedding_model_id: string | null;
  rerank_model_id: string | null;
  decision_model_id: string | null;
}

const ERROR_CODE_MEANING: Record<string, string> = {
  MODEL_NOT_READY: '所选模型不在目录、未就绪或模型用途/计价形态与默认项不匹配',
  GATEWAY_PARAM_REJECTED: '提交字段被服务端拒绝',
  MODEL_DEFAULTS_VERSION_CONFLICT: '默认模型配置已被他人更新，请刷新后重试',
};

function isVersionConflict(cause: unknown): boolean {
  return cause instanceof ApiRequestError && cause.problem.code === 'MODEL_DEFAULTS_VERSION_CONFLICT';
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', {hour12: false});
}

interface SaveFailureView {
  detail: string;
  code: string | null;
  meaning: string | null;
  traceId: string | null;
}

function describeFailure(cause: unknown, fallback: string): SaveFailureView {
  const failure = formatApiError(cause, fallback);
  return {
    detail: failure.detail,
    code: failure.code ?? null,
    meaning: failure.code ? (ERROR_CODE_MEANING[failure.code] ?? null) : null,
    traceId: failure.traceId ?? null,
  };
}

function failureMetaParts(failure: SaveFailureView): string[] {
  const parts: string[] = [];
  if (failure.code) {
    parts.push(failure.meaning ? `${failure.meaning}（${failure.code}）` : failure.code);
  }
  if (failure.traceId) {
    parts.push(`trace_id: ${failure.traceId}`);
  }
  return parts;
}

function formatFailureLine(failure: SaveFailureView): string {
  const meta = failureMetaParts(failure);
  return meta.length > 0 ? `${failure.detail}（${meta.join(' · ')}）` : failure.detail;
}

function FailureDetail({failure}: {failure: SaveFailureView}) {
  const {token} = theme.useToken();
  const meta = failureMetaParts(failure);
  return (
    <Space orientation="vertical" size={token.marginXXS} style={{display: 'flex'}}>
      <Typography.Text>{failure.detail}</Typography.Text>
      {meta.length > 0 && (
        <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
          {meta.join(' · ')}
        </Typography.Text>
      )}
    </Space>
  );
}

function HintIcon({
  label,
  tone = 'info',
  lines,
}: {
  label: string;
  tone?: 'info' | 'warning';
  lines: string[];
}) {
  const {token} = theme.useToken();
  const Icon = tone === 'warning' ? ExclamationCircleFilled : InfoCircleOutlined;
  return (
    <Tooltip
      trigger={['hover', 'focus']}
      mouseEnterDelay={0.05}
      title={(
        <Space orientation="vertical" size={token.marginXXS} style={{display: 'flex'}}>
          {lines.map(line => (
            <span key={line}>{line}</span>
          ))}
        </Space>
      )}>
      <span
        role="img"
        tabIndex={0}
        aria-label={label}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          cursor: 'help',
          color: tone === 'warning' ? token.colorWarning : token.colorTextTertiary,
          fontSize: token.fontSizeSM,
          lineHeight: 1,
        }}>
        <Icon />
      </span>
    </Tooltip>
  );
}

function InlineLabel({text, icon}: {text: string; icon?: ReactNode}) {
  const {token} = theme.useToken();
  return (
    <Flex component="span" align="center" gap={token.marginXXS} style={{display: 'inline-flex'}}>
      <span>{text}</span>
      {icon}
    </Flex>
  );
}

function SummaryValue({text, muted = false}: {text: string; muted?: boolean}) {
  const {token} = theme.useToken();
  return (
    <span
      title={text}
      style={{
        display: 'block',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        fontFamily: token.fontFamily,
        fontSize: token.fontSizeHeading5,
        fontWeight: muted ? undefined : token.fontWeightStrong,
        color: muted ? token.colorTextTertiary : token.colorText,
      }}>
      {text}
    </span>
  );
}

function StateBadge({text}: {text: string}) {
  const {token} = theme.useToken();
  return (
    <Flex align="center" gap={4} style={{flex: 'none'}}>
      <ExclamationCircleFilled
        aria-hidden
        style={{fontSize: token.fontSizeSM, color: token.colorWarning}}
      />
      <Typography.Text type="warning" style={{fontSize: token.fontSizeSM}}>
        {text}
      </Typography.Text>
    </Flex>
  );
}

function SelectedModelLabel({model}: {model: AdminModel}) {
  const {token} = theme.useToken();
  const readiness = modelReadiness(model);
  return (
    <Flex align="center" gap={token.marginXS} style={{minWidth: 0}}>
      <Typography.Text ellipsis style={{minWidth: 0, flex: 1}}>
        {model.label}
      </Typography.Text>
      {!readiness.ready && (
        <>
          {' '}
          <StateBadge text={readiness.label} />
        </>
      )}
    </Flex>
  );
}

type CandidateKind = 'chat' | 'embedding' | 'rerank' | 'decision';

interface ModelOption {
  value: string;
  label: string;
  model: AdminModel;
  kind: CandidateKind;
}

interface ModelCardView {
  value: string;
  muted: boolean;
  statusShort: string;
  tone: 'info' | 'warning';
  lines: string[];
}

function modelUnavailableDetail(kind: CandidateKind, model: AdminModel): string {
  if (kind === 'embedding' && effectiveModelState(model) === 'embedding_dimension_incomplete') {
    return '向量维度未补齐，不可用于向量用途、不路由不计费；请先在模型配置补齐向量维度';
  }
  const readiness = modelReadiness(model);
  const reason = model.default_reason ?? null;
  return reason && reason !== readiness.label ? reason : readiness.label;
}

function modelCardView(
  kind: CandidateKind,
  modelId: string | null,
  models: AdminModel[],
  modelsReady: boolean,
  modelsFailed: boolean,
  unsetHint: string,
  optional = false,
): ModelCardView {
  if (modelId === null) {
    return {
      value: '未配置',
      muted: true,
      statusShort: '未配置',
      tone: optional ? 'info' : 'warning',
      lines: [unsetHint],
    };
  }
  if (modelsFailed) {
    return {
      value: modelId,
      muted: false,
      statusShort: '读取失败',
      tone: 'warning',
      lines: ['模型目录读取失败，无法确认来源与就绪状态'],
    };
  }
  const model = models.find(item => item.model_id === modelId) ?? null;
  if (!model) {
    if (!modelsReady) {
      return {
        value: modelId,
        muted: false,
        statusShort: '正在确认',
        tone: 'info',
        lines: ['正在确认模型状态'],
      };
    }
    return {
      value: modelId,
      muted: false,
      statusShort: '不在模型目录',
      tone: 'warning',
      lines: ['不在模型目录', '请重新选择模型或补齐模型配置。'],
    };
  }
  const readiness = modelReadiness(model);
  const lines = [`来源：平台模型 · 就绪状态：${readiness.label}`];
  if (!readiness.ready) {
    const detail = modelUnavailableDetail(kind, model);
    if (detail !== readiness.label) {
      lines.push(detail);
    }
    lines.push('请重新选择或补齐模型配置。');
  }
  return {
    value: model.label,
    muted: false,
    statusShort: readiness.label,
    tone: readiness.ready ? 'info' : 'warning',
    lines,
  };
}

function modelIssueNote(
  kind: CandidateKind,
  kindLabel: string,
  modelId: string | null | undefined,
  models: AdminModel[],
  modelsReady: boolean,
  modelsFailed: boolean,
): string | null {
  if (modelsFailed) {
    return '模型目录读取失败，候选模型与就绪状态无法确认。';
  }
  if (!modelsReady || modelId === undefined) {
    return null;
  }
  if (modelId === null) {
    if (kind === 'rerank' || kind === 'decision') {
      return null;
    }
    const impact = kind === 'chat'
      ? '账号的记忆写回与记忆整理将被拒绝'
      : '记忆索引与知识库建库、检索将被拒绝';
    return `未配置${kindLabel}：${impact}。`;
  }
  const model = models.find(item => item.model_id === modelId) ?? null;
  if (!model) {
    return `${kindLabel}「${modelId}」不在模型目录中，请重新选择。`;
  }
  const readiness = modelReadiness(model);
  if (!readiness.ready) {
    return `${kindLabel}「${model.label}」当前不可用（${modelUnavailableDetail(kind, model)}），请重新选择或补齐模型配置。`;
  }
  return null;
}

function candidateLabel(model: AdminModel, kind: CandidateKind = 'chat'): string {
  const readiness = modelReadiness(model);
  const parts = [model.model_id];
  if (kind === 'embedding') {
    const dimension = effectiveEmbeddingDimension(model);
    if (dimension != null) {
      parts.push(`向量维度 ${dimension}`);
    } else if (readiness.label !== '向量维度未补齐') {
      parts.push('向量维度未补齐');
    }
  }
  if (!readiness.ready) {
    parts.push(readiness.label);
  }
  return `${model.label}（${parts.join('，')}）`;
}

function candidateOptions(models: AdminModel[], kind: CandidateKind = 'chat'): ModelOption[] {
  return models.map(model => ({
    value: model.model_id,
    label: candidateLabel(model, kind),
    model,
    kind,
  }));
}

function modelOptionMeta(model: AdminModel, kind: CandidateKind): string {
  const parts = [model.model_id];
  if (kind === 'embedding') {
    const dimension = effectiveEmbeddingDimension(model);
    parts.push(dimension != null ? `向量维度 ${dimension}` : '向量维度未补齐');
  }
  return parts.join(' · ');
}

function ModelOptionContent({model, kind}: {model: AdminModel; kind: CandidateKind}) {
  const {token} = theme.useToken();
  const readiness = modelReadiness(model);
  return (
    <Flex vertical gap={token.marginXXS} style={{minWidth: 0}}>
      <Flex align="center" gap={token.marginXS} style={{minWidth: 0}}>
        <Typography.Text ellipsis style={{minWidth: 0, flex: 1}}>
          {model.label}
        </Typography.Text>
        {!readiness.ready && (
          <>
            {' '}
            <StateBadge text={readiness.label} />
          </>
        )}
      </Flex>
      {' '}
      <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
        {modelOptionMeta(model, kind)}
      </Typography.Text>
    </Flex>
  );
}

export default function ModelDefaultsPage() {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<DefaultsFormValues>();
  const [baseline, setBaseline] = useState<DefaultsSnapshot | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<SaveFailureView | null>(null);
  const [conflict, setConflict] = useState<SaveFailureView | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const defaultsQuery = useQuery({
    queryKey: ['platform-model-defaults'],
    queryFn: getPlatformModelDefaults,
  });
  const modelsQuery = useQuery({queryKey: ['admin-models'], queryFn: listAdminModels});
  const defaults = defaultsQuery.data;
  const models = modelsQuery.data ?? [];
  const modelsReady = modelsQuery.isSuccess;
  const modelsFailed = modelsQuery.isError;
  const loaded = defaults !== undefined && baseline !== null;
  const editable = loaded && modelsReady && !saving;
  const cardsLoading = defaultsQuery.isLoading || modelsQuery.isLoading;
  const defaultsFailed = defaultsQuery.isError;

  useEffect(() => {
    if (!defaults || dirty) {
      return;
    }
    const next: DefaultsSnapshot = {
      memory_model_id: defaults.memory_model_id,
      embedding_model_id: defaults.embedding_model_id,
      rerank_model_id: defaults.rerank_model_id,
      decision_model_id: defaults.decision_model_id,
    };
    setBaseline(next);
    form.setFieldsValue(next);
  }, [defaults, dirty, form]);

  const failedCard: ModelCardView = {
    value: '—',
    muted: true,
    statusShort: '读取失败',
    tone: 'warning',
    lines: ['默认模型配置读取失败，请刷新页面后重试。'],
  };
  const memoryView = defaultsFailed
    ? failedCard
    : modelCardView('chat', defaults?.memory_model_id ?? null, models, modelsReady, modelsFailed,
      '未配置：账号的记忆写回与记忆整理将被拒绝');
  const embeddingView = defaultsFailed
    ? failedCard
    : modelCardView('embedding', defaults?.embedding_model_id ?? null, models, modelsReady, modelsFailed,
      '未配置：记忆索引与知识库建库、检索将被拒绝');
  const rerankView = defaultsFailed
    ? failedCard
    : modelCardView('rerank', defaults?.rerank_model_id ?? null, models, modelsReady, modelsFailed,
      '未配置：知识库检索重排关闭（保留向量序）', true);
  const decisionView = defaultsFailed
    ? failedCard
    : modelCardView('decision', defaults?.decision_model_id ?? null, models, modelsReady, modelsFailed,
      '未配置：决策辅助关闭（知识检索过滤与权限确认风险辅助不启用）', true);

  const memoryIssue = modelIssueNote(
    'chat', '记忆模型', defaults === undefined ? undefined : defaults.memory_model_id,
    models, modelsReady, modelsFailed,
  );
  const embeddingIssue = modelIssueNote(
    'embedding', '向量模型', defaults === undefined ? undefined : defaults.embedding_model_id,
    models, modelsReady, modelsFailed,
  );
  const rerankIssue = modelIssueNote(
    'rerank', '默认重排模型', defaults === undefined ? undefined : defaults.rerank_model_id,
    models, modelsReady, modelsFailed,
  );
  const decisionIssue = modelIssueNote(
    'decision', '决策模型', defaults === undefined ? undefined : defaults.decision_model_id,
    models, modelsReady, modelsFailed,
  );

  const memoryCandidates = memoryModelCandidates(models);
  const embeddingCandidates = embeddingModelCandidates(models);
  const rerankCandidates = rerankModelCandidates(models);
  const decisionCandidates = decisionModelCandidates(models);
  const excludedEmbedding = embeddingModelsMissingDimensions(models);
  const memoryOptions = candidateOptions(memoryCandidates, 'chat');
  const embeddingOptions = candidateOptions(embeddingCandidates, 'embedding');
  const rerankOptions = candidateOptions(rerankCandidates, 'rerank');
  const decisionOptions = candidateOptions(decisionCandidates, 'decision');
  const memoryEmptyHint =
    modelsReady && memoryCandidates.length === 0
      ? '暂无对话模型候选：请先在模型渠道维护 purpose=chat 的模型描述。'
      : null;
  const embeddingEmptyHint =
    modelsReady && embeddingCandidates.length === 0
      ? excludedEmbedding.length > 0
        ? '暂无可用向量模型候选：请先在模型配置补齐向量维度规格。'
        : '暂无向量模型候选：请先在模型渠道维护 purpose=embedding 的模型。'
      : null;
  const excludedEmbeddingHint = excludedEmbedding.length > 0
    ? `以下向量模型未补齐向量维度规格，不进入候选：${excludedEmbedding.map(model => `${model.label}（${model.model_id}）`).join('、')}；请先在模型配置补齐维度允许值与默认值。`
    : null;
  const rerankEmptyHint =
    modelsReady && rerankCandidates.length === 0
      ? '暂无重排模型候选：请先在模型渠道维护 purpose=rerank 的模型。'
      : null;
  const decisionEmptyHint =
    modelsReady && decisionCandidates.length === 0
      ? '暂无决策模型候选：请先在模型渠道维护 purpose=decision 且 billing_profile=decision_input 的模型。'
      : null;

  const memoryFieldLines = [
    '供记忆写回与记忆整理调用；仅对话模型可选。',
    ...(memoryIssue ? [memoryIssue] : []),
    ...(memoryEmptyHint ? [memoryEmptyHint] : []),
  ];
  const embeddingFieldLines = [
    '记忆与知识库共用，切换后既有知识库保持旧模型（换模型须新建库），记忆侧需重建索引。',
    ...(embeddingIssue ? [embeddingIssue] : []),
    ...(embeddingEmptyHint ? [embeddingEmptyHint] : []),
    ...(excludedEmbeddingHint ? [excludedEmbeddingHint] : []),
  ];
  const rerankFieldLines = [
    '未配置时重排关闭；配置后不可用或调用失败会保留向量序并记录原因，不静默关闭。',
    ...(rerankIssue ? [rerankIssue] : []),
    ...(rerankEmptyHint ? [rerankEmptyHint] : []),
  ];
  const decisionFieldLines = [
    '未配置时决策辅助关闭；用于知识检索相关性过滤与普通权限确认风险辅助。',
    ...(decisionIssue ? [decisionIssue] : []),
    ...(decisionEmptyHint ? [decisionEmptyHint] : []),
  ];
  const memoryFieldTone = memoryIssue || memoryEmptyHint ? 'warning' : 'info';
  const embeddingFieldTone =
    embeddingIssue || embeddingEmptyHint || excludedEmbeddingHint ? 'warning' : 'info';
  const rerankFieldTone = rerankIssue || rerankEmptyHint ? 'warning' : 'info';
  const decisionFieldTone = decisionIssue || decisionEmptyHint ? 'warning' : 'info';

  const selectedLabelRender = ({value}: {value: unknown}) => {
    const id = typeof value === 'string' ? value : null;
    if (!id) {
      return null;
    }
    const model = models.find(item => item.model_id === id);
    return model ? <SelectedModelLabel model={model} /> : id;
  };
  const emptyOptions = (hint: string | null) => (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={hint ?? '暂无可选模型'} />
  );

  const reset = () => {
    if (baseline) {
      form.setFieldsValue(baseline);
    }
    setDirty(false);
    setSaveError(null);
    setConflict(null);
    setRefreshError(null);
  };

  const refreshLatest = async () => {
    if (refreshing) {
      return;
    }
    setRefreshing(true);
    setRefreshError(null);
    try {
      // 重新读取最新版本；保留表单未保存选择（dirty 不变，不静默覆盖）
      const latest = await getPlatformModelDefaults();
      queryClient.setQueryData(['platform-model-defaults'], latest);
      setBaseline({
        memory_model_id: latest.memory_model_id,
        embedding_model_id: latest.embedding_model_id,
        rerank_model_id: latest.rerank_model_id,
        decision_model_id: latest.decision_model_id,
      });
      setConflict(null);
      message.info(`已重新读取最新配置（v${latest.version}）；当前未保存的选择已保留，请确认后重新保存`);
    } catch (cause) {
      setRefreshError(
        `刷新最新配置失败：${formatFailureLine(describeFailure(cause, '请稍后重试'))}`,
      );
    } finally {
      setRefreshing(false);
    }
  };

  const save = async (values: DefaultsFormValues) => {
    if (!loaded || !modelsReady || saving) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    setConflict(null);
    setRefreshError(null);
    try {
      const result = await updatePlatformModelDefaults({
        memory_model_id: values.memory_model_id ?? null,
        embedding_model_id: values.embedding_model_id ?? null,
        rerank_model_id: values.rerank_model_id ?? null,
        decision_model_id: values.decision_model_id ?? null,
      });
      queryClient.setQueryData(['platform-model-defaults'], result);
      const next: DefaultsSnapshot = {
        memory_model_id: result.memory_model_id,
        embedding_model_id: result.embedding_model_id,
        rerank_model_id: result.rerank_model_id,
        decision_model_id: result.decision_model_id,
      };
      setBaseline(next);
      form.setFieldsValue(next);
      setDirty(false);
      message.success(`默认模型已保存（版本 v${result.version}），新配置立即生效`);
      await queryClient.invalidateQueries({queryKey: ['platform-model-defaults']});
    } catch (cause) {
      const failure = describeFailure(cause, '默认模型保存失败，请稍后重试');
      if (isVersionConflict(cause)) {
        setConflict(failure);
      } else {
        setSaveError(failure);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {defaultsQuery.isError && (
        <Alert
          type="error"
          showIcon
          title="默认模型配置读取失败"
          description="请刷新页面后重试；读取失败期间不可保存。"
          style={{marginBottom: token.marginMD}}
        />
      )}
      {modelsFailed && (
        <Alert
          type="error"
          showIcon
          title="模型目录读取失败"
          description="候选模型与就绪状态无法确认，暂不可保存默认模型。"
          style={{marginBottom: token.marginMD}}
        />
      )}
      <div style={{marginBottom: token.marginMD}}>
        <MetricGrid columns={4}>
          <MetricCard
            label={(
              <InlineLabel
                text="记忆模型"
                icon={cardsLoading ? undefined : (
                  <HintIcon
                    label={`记忆模型状态：${memoryView.statusShort}`}
                    tone={memoryView.tone}
                    lines={memoryView.lines}
                  />
                )}
              />
            )}
            value={(
              <SummaryValue
                text={cardsLoading ? '—' : memoryView.value}
                muted={cardsLoading || memoryView.muted}
              />
            )}
            loading={cardsLoading}
          />
          <MetricCard
            label={(
              <InlineLabel
                text="向量模型"
                icon={cardsLoading ? undefined : (
                  <HintIcon
                    label={`向量模型状态：${embeddingView.statusShort}`}
                    tone={embeddingView.tone}
                    lines={embeddingView.lines}
                  />
                )}
              />
            )}
            value={(
              <SummaryValue
                text={cardsLoading ? '—' : embeddingView.value}
                muted={cardsLoading || embeddingView.muted}
              />
            )}
            loading={cardsLoading}
          />
          <MetricCard
            label={(
              <InlineLabel
                text="默认重排模型"
                icon={cardsLoading ? undefined : (
                  <HintIcon
                    label={`默认重排模型状态：${rerankView.statusShort}`}
                    tone={rerankView.tone}
                    lines={rerankView.lines}
                  />
                )}
              />
            )}
            value={(
              <SummaryValue
                text={cardsLoading ? '—' : rerankView.value}
                muted={cardsLoading || rerankView.muted}
              />
            )}
            loading={cardsLoading}
          />
          <MetricCard
            label={(
              <InlineLabel
                text="决策模型"
                icon={cardsLoading ? undefined : (
                  <HintIcon
                    label={`决策模型状态：${decisionView.statusShort}`}
                    tone={decisionView.tone}
                    lines={decisionView.lines}
                  />
                )}
              />
            )}
            value={(
              <SummaryValue
                text={cardsLoading ? '—' : decisionView.value}
                muted={cardsLoading || decisionView.muted}
              />
            )}
            loading={cardsLoading}
          />
          <MetricCard
            label="配置版本"
            value={(
              <SummaryValue
                text={
                  defaultsQuery.isLoading || defaultsFailed
                    ? '—'
                    : defaults
                      ? defaults.version > 0
                        ? `v${defaults.version}`
                        : '未设置'
                      : '—'
                }
                muted={
                  defaultsQuery.isLoading ||
                  defaultsFailed ||
                  !defaults ||
                  defaults.version <= 0
                }
              />
            )}
            hint={
              defaultsQuery.isLoading || defaultsFailed
                ? undefined
                : defaults
                  ? defaults.updated_at
                    ? `最近更新 ${formatDateTime(defaults.updated_at)}`
                    : '尚未保存过默认配置'
                  : undefined
            }
            loading={defaultsQuery.isLoading}
          />
        </MetricGrid>
      </div>
      <Form<DefaultsFormValues>
        aria-label="默认模型设置"
        form={form}
        layout="vertical"
        disabled={!editable}
        onValuesChange={() => setDirty(true)}
        onFinish={values => void save(values)}>
        <Card
          title={
            <SectionTitle
              title="默认模型"
              description="平台级一套默认：账号的记忆模型、向量模型与默认重排模型默认取此处配置，客户端只读展示"
            />
          }
          style={{width: '100%'}}>
          {conflict && (
            <Alert
              type="error"
              showIcon
              title="默认模型配置已被他人更新，请刷新后重试"
              description={(
                <Space orientation="vertical" size={token.marginXS} style={{display: 'flex'}}>
                  <FailureDetail failure={conflict} />
                  <Typography.Text type="secondary">
                    点击「刷新最新配置」将重新读取默认模型配置并回显最新版本；当前未保存的选择会保留，请确认后重新保存。
                  </Typography.Text>
                  {refreshError && <Typography.Text type="danger">{refreshError}</Typography.Text>}
                </Space>
              )}
              action={(
                <Button size="small" loading={refreshing} onClick={() => void refreshLatest()}>
                  刷新最新配置
                </Button>
              )}
              style={{marginBottom: token.marginMD}}
            />
          )}
          {saveError && (
            <Alert
              type="error"
              showIcon
              title="默认模型保存失败"
              description={<FailureDetail failure={saveError} />}
              style={{marginBottom: token.marginMD}}
            />
          )}
          <FormGrid>
            <Form.Item
              name="memory_model_id"
              label={(
                <InlineLabel
                  text="记忆模型"
                  icon={<HintIcon label="记忆模型提示" tone={memoryFieldTone} lines={memoryFieldLines} />}
                />
              )}
              style={{marginBottom: 0}}>
              <Select
                aria-label="记忆模型"
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="未配置记忆模型"
                loading={modelsQuery.isLoading}
                options={memoryOptions}
                optionRender={option => (
                  <ModelOptionContent model={option.data.model} kind={option.data.kind} />
                )}
                labelRender={selectedLabelRender}
                notFoundContent={emptyOptions(memoryEmptyHint)}
              />
            </Form.Item>
            <Form.Item
              name="embedding_model_id"
              label={(
                <InlineLabel
                  text="向量模型"
                  icon={<HintIcon label="向量模型提示" tone={embeddingFieldTone} lines={embeddingFieldLines} />}
                />
              )}
              style={{marginBottom: 0}}>
              <Select
                aria-label="向量模型"
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="未配置向量模型"
                loading={modelsQuery.isLoading}
                options={embeddingOptions}
                optionRender={option => (
                  <ModelOptionContent model={option.data.model} kind={option.data.kind} />
                )}
                labelRender={selectedLabelRender}
                notFoundContent={emptyOptions(embeddingEmptyHint)}
              />
            </Form.Item>
            <Form.Item
              name="rerank_model_id"
              label={(
                <InlineLabel
                  text="默认重排模型"
                  icon={<HintIcon label="默认重排模型提示" tone={rerankFieldTone} lines={rerankFieldLines} />}
                />
              )}
              style={{marginBottom: 0}}>
              <Select
                aria-label="默认重排模型"
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="未配置重排模型"
                loading={modelsQuery.isLoading}
                options={rerankOptions}
                optionRender={option => (
                  <ModelOptionContent model={option.data.model} kind={option.data.kind} />
                )}
                labelRender={selectedLabelRender}
                notFoundContent={emptyOptions(rerankEmptyHint)}
              />
            </Form.Item>
            <Form.Item
              name="decision_model_id"
              label={(
                <InlineLabel
                  text="决策模型"
                  icon={<HintIcon label="决策模型提示" tone={decisionFieldTone} lines={decisionFieldLines} />}
                />
              )}
              style={{marginBottom: 0}}>
              <Select
                aria-label="决策模型"
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="未配置决策模型"
                loading={modelsQuery.isLoading}
                options={decisionOptions}
                optionRender={option => (
                  <ModelOptionContent model={option.data.model} kind={option.data.kind} />
                )}
                labelRender={selectedLabelRender}
                notFoundContent={emptyOptions(decisionEmptyHint)}
              />
            </Form.Item>
          </FormGrid>
        </Card>
      </Form>
      <SaveBar dirty={dirty} saving={saving} onSave={() => form.submit()} onReset={reset} />
      <SaveBarSpacer />
    </>
  );
}
