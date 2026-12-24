// 平台默认模型设置页（console-ui.md §7.2 / ADR-034）：平台级一套记忆模型与向量模型默认项，
// 客户端只读下发；候选按能力标签筛选，未配置与不可用状态显式展示，保存失败展示真实原因与错误码语义。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Col, Empty, Form, Row, Select, Space, Typography, theme} from 'antd';
import {useEffect, useState} from 'react';
import {ApiRequestError, formatApiError} from '@/api/http';
import {
  getPlatformModelDefaults,
  listAdminModels,
  updatePlatformModelDefaults,
  type AdminModel,
} from '@/api/model';
import {FormGrid} from '@/components/FormGrid';
import MetricCard from '@/components/MetricCard';
import SectionTitle from '@/components/SectionTitle';
import {SaveBar, SaveBarSpacer} from '@/domains/platform/settings/SaveBar';
import {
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
}

interface DefaultsSnapshot {
  memory_model_id: string | null;
  embedding_model_id: string | null;
  rerank_model_id: string | null;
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

function saveFailureText(cause: unknown): string {
  const failure = formatApiError(cause, '默认模型保存失败，请稍后重试');
  if (!failure.code) {
    return failure.traceId ? `${failure.detail}（trace_id: ${failure.traceId}）` : failure.detail;
  }
  const meaning = ERROR_CODE_MEANING[failure.code];
  const meta = [meaning ? `${meaning}（${failure.code}）` : failure.code];
  if (failure.traceId) {
    meta.push(`trace_id: ${failure.traceId}`);
  }
  return `${failure.detail}；${meta.join('，')}`;
}

function cardContent(
  modelId: string | null,
  models: AdminModel[],
  modelsReady: boolean,
  modelsFailed: boolean,
  unsetHint: string,
): {value: string; hint: string} {
  if (modelId === null) {
    return {value: '未配置', hint: unsetHint};
  }
  if (modelsFailed) {
    return {value: modelId, hint: '模型目录读取失败，无法确认来源与就绪状态'};
  }
  const model = models.find(item => item.model_id === modelId) ?? null;
  if (!model) {
    return {value: modelId, hint: modelsReady ? '不在模型目录' : '正在确认模型状态'};
  }
  const readiness = modelReadiness(model);
  return {value: model.label, hint: `来源：平台模型 · 就绪状态：${readiness.label}`};
}

function candidateLabel(model: AdminModel, kind: 'chat' | 'embedding' | 'rerank' = 'chat'): string {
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

function candidateOptions(models: AdminModel[], kind: 'chat' | 'embedding' | 'rerank' = 'chat') {
  return models.map(model => ({value: model.model_id, label: candidateLabel(model, kind)}));
}

function FieldExtra({
  description,
  emptyHint,
  incompleteHint,
}: {
  description: string;
  emptyHint: string | null;
  incompleteHint?: string | null;
}) {
  const {token} = theme.useToken();
  return (
    <Space orientation="vertical" size={token.marginXXS} style={{display: 'flex'}}>
      <Typography.Text type="secondary">{description}</Typography.Text>
      {emptyHint && <Typography.Text type="warning">{emptyHint}</Typography.Text>}
      {incompleteHint && <Typography.Text type="warning">{incompleteHint}</Typography.Text>}
    </Space>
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
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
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
    };
    setBaseline(next);
    form.setFieldsValue(next);
  }, [defaults, dirty, form]);

  const memoryCard = cardContent(
    defaults?.memory_model_id ?? null,
    models,
    modelsReady,
    modelsFailed,
    '未配置：账号的记忆写回与记忆整理将被拒绝',
  );
  const embeddingCard = cardContent(
    defaults?.embedding_model_id ?? null,
    models,
    modelsReady,
    modelsFailed,
    '未配置：记忆索引与知识库建库、检索将被拒绝',
  );
  const rerankCard = cardContent(
    defaults?.rerank_model_id ?? null,
    models,
    modelsReady,
    modelsFailed,
    '未配置：知识库检索重排关闭（保留向量序）',
  );

  const missingNotes: string[] = [];
  if (defaults?.memory_model_id === null) {
    missingNotes.push('未配置记忆模型：账号的记忆写回与记忆整理将被拒绝。');
  }
  if (defaults?.embedding_model_id === null) {
    missingNotes.push('未配置向量模型：记忆索引与知识库建库、检索将被拒绝。');
  }

  const unavailableNotes: string[] = [];
  const inspectUnavailable = (kindLabel: string, modelId: string | null) => {
    if (!modelsReady || modelId === null) {
      return;
    }
    const model = models.find(item => item.model_id === modelId) ?? null;
    if (!model) {
      unavailableNotes.push(`${kindLabel}「${modelId}」不在模型目录中，请重新选择。`);
      return;
    }
    const readiness = modelReadiness(model);
    if (!readiness.ready) {
      const reason = kindLabel === '向量模型' && effectiveModelState(model) === 'embedding_dimension_incomplete'
        ? '向量维度未补齐，不可用于向量用途、不路由不计费；请先在模型配置补齐向量维度'
        : readiness.label;
      unavailableNotes.push(
        `${kindLabel}「${model.label}」当前不可用（${reason}），请重新选择或补齐模型配置。`,
      );
    }
  };
  inspectUnavailable('记忆模型', defaults?.memory_model_id ?? null);
  inspectUnavailable('向量模型', defaults?.embedding_model_id ?? null);
  inspectUnavailable('默认重排模型', defaults?.rerank_model_id ?? null);

  const memoryCandidates = memoryModelCandidates(models);
  const embeddingCandidates = embeddingModelCandidates(models);
  const rerankCandidates = rerankModelCandidates(models);
  const excludedEmbedding = embeddingModelsMissingDimensions(models);
  const memoryOptions = candidateOptions(memoryCandidates, 'chat');
  const embeddingOptions = candidateOptions(embeddingCandidates, 'embedding');
  const rerankOptions = candidateOptions(rerankCandidates, 'rerank');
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
  const embeddingLabelRender = ({value}: {value: unknown}) => {
    const id = typeof value === 'string' ? value : null;
    if (!id) {
      return null;
    }
    const model = models.find(item => item.model_id === id);
    return model ? candidateLabel(model, 'embedding') : id;
  };
  const rerankLabelRender = ({value}: {value: unknown}) => {
    const id = typeof value === 'string' ? value : null;
    if (!id) {
      return null;
    }
    const model = models.find(item => item.model_id === id);
    return model ? candidateLabel(model, 'rerank') : id;
  };
  const emptyOptions = (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可选模型" />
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
      });
      setConflict(null);
      message.info(`已重新读取最新配置（v${latest.version}）；当前未保存的选择已保留，请确认后重新保存`);
    } catch (cause) {
      setRefreshError(`刷新最新配置失败：${saveFailureText(cause)}`);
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
      });
      queryClient.setQueryData(['platform-model-defaults'], result);
      const next: DefaultsSnapshot = {
        memory_model_id: result.memory_model_id,
        embedding_model_id: result.embedding_model_id,
        rerank_model_id: result.rerank_model_id,
      };
      setBaseline(next);
      form.setFieldsValue(next);
      setDirty(false);
      message.success(`默认模型已保存（版本 v${result.version}），新配置立即生效`);
      await queryClient.invalidateQueries({queryKey: ['platform-model-defaults']});
    } catch (cause) {
      const failureText = saveFailureText(cause);
      if (isVersionConflict(cause)) {
        setConflict(failureText);
      } else {
        setSaveError(failureText);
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
          style={{marginBottom: token.marginLG}}
        />
      )}
      {modelsFailed && (
        <Alert
          type="error"
          showIcon
          title="模型目录读取失败"
          description="候选模型与就绪状态无法确认，暂不可保存默认模型。"
          style={{marginBottom: token.marginLG}}
        />
      )}
      {loaded && missingNotes.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title="默认模型未配置"
          description={missingNotes.join(' ')}
          style={{marginBottom: token.marginLG}}
        />
      )}
      {loaded && unavailableNotes.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title="默认模型不可用"
          description={unavailableNotes.join(' ')}
          style={{marginBottom: token.marginLG}}
        />
      )}
      <Row gutter={[token.marginMD, token.marginMD]} style={{marginBottom: token.marginLG}}>
        <Col xs={24} sm={6}>
          <MetricCard
            label="记忆模型"
            value={cardsLoading || defaultsFailed ? '—' : memoryCard.value}
            hint={
              defaultsFailed
                ? '读取失败'
                : cardsLoading
                  ? undefined
                  : memoryCard.hint
            }
            loading={cardsLoading}
          />
        </Col>
        <Col xs={24} sm={6}>
          <MetricCard
            label="向量模型"
            value={cardsLoading || defaultsFailed ? '—' : embeddingCard.value}
            hint={
              defaultsFailed
                ? '读取失败'
                : cardsLoading
                  ? undefined
                  : embeddingCard.hint
            }
            loading={cardsLoading}
          />
        </Col>
        <Col xs={24} sm={6}>
          <MetricCard
            label="默认重排模型"
            value={cardsLoading || defaultsFailed ? '—' : rerankCard.value}
            hint={
              defaultsFailed
                ? '读取失败'
                : cardsLoading
                  ? undefined
                  : rerankCard.hint
            }
            loading={cardsLoading}
          />
        </Col>
        <Col xs={24} sm={6}>
          <MetricCard
            label="配置版本"
            value={
              defaultsQuery.isLoading || defaultsFailed
                ? '—'
                : defaults
                  ? defaults.version > 0
                    ? `v${defaults.version}`
                    : '未设置'
                  : '—'
            }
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
        </Col>
      </Row>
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
                <Space orientation="vertical" size={token.marginXXS} style={{display: 'flex'}}>
                  <Typography.Text>{conflict}</Typography.Text>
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
              description={saveError}
              style={{marginBottom: token.marginMD}}
            />
          )}
          <FormGrid>
            <Form.Item
              name="memory_model_id"
              label="记忆模型"
              style={{marginBottom: 0}}
              extra={
                <FieldExtra
                  description="仅 model_purpose=chat 的记忆/对话模型候选；供记忆写回与记忆整理调用。"
                  emptyHint={memoryEmptyHint}
                />
              }>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="未配置记忆模型"
                loading={modelsQuery.isLoading}
                options={memoryOptions}
                notFoundContent={emptyOptions}
              />
            </Form.Item>
            <Form.Item
              name="embedding_model_id"
              label="向量模型"
              style={{marginBottom: 0}}
              extra={
                <FieldExtra
                  description="仅 model_purpose=embedding 且维度规格有效的向量模型候选（不要求上架）；来源为平台模型（客户端本地档属自定义模型，不在此维护）。记忆与知识库共用同一向量模型，切换后既有知识库保持旧模型（换模型须新建库），记忆侧需重建索引。"
                  emptyHint={embeddingEmptyHint}
                  incompleteHint={excludedEmbeddingHint}
                />
              }>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="未配置向量模型"
                loading={modelsQuery.isLoading}
                options={embeddingOptions}
                labelRender={embeddingLabelRender}
                notFoundContent={emptyOptions}
              />
            </Form.Item>
            <Form.Item
              name="rerank_model_id"
              label="默认重排模型"
              style={{marginBottom: 0}}
              extra={
                <FieldExtra
                  description="仅 model_purpose=rerank 的模型候选（billing_profile=rerank_input）；未配置时重排关闭。配置后不可用或调用失败将保留向量序并记录 rerank_failed/审计原因，不静默关闭。"
                  emptyHint={rerankEmptyHint}
                />
              }>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="未配置重排模型"
                loading={modelsQuery.isLoading}
                options={rerankOptions}
                labelRender={rerankLabelRender}
                notFoundContent={emptyOptions}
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
