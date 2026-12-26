import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {AdminModel} from '@/api/model';
import ModelDefaultsPage from '../ModelDefaultsPage';
import {
  decisionModelCandidates,
  embeddingModelCandidates,
  memoryModelCandidates,
  rerankModelCandidates,
} from '../modelDefaultCandidates';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function adminModel(overrides: Partial<AdminModel> = {}): AdminModel {
  return {
    model_id: 'deepseek/deepseek-v4',
    label: 'DeepSeek V4',
    provider: 'deepseek',
    icon_url: null,
    state: 'ready',
    is_available: true,
    default_level: 'medium',
    default_level_override: null,
    thinking_levels: ['low', 'medium', 'high', 'xhigh', 'max'],
    rate_version: 1,
    effective_from: '2026-12-01T00:00:00Z',
    effective_to: null,
    upcoming_effective_from: null,
    coefficient: 1,
    exchange_ratio: 1000,
    min_charge_credits: 0,
    input_uncached_credits_per_mtok: 1000,
    cache_read_credits_per_mtok: 100,
    cache_write_credits_per_mtok: 1200,
    output_credits_per_mtok: 2000,
    thinking_output_credits_per_mtok: null,
    provider_price: null,
    display_name: null,
    channel_ids: [],
    capabilities: ['text'],
    ...overrides,
  };
}

const embeddingSpec = {
  model_purpose: 'embedding' as const,
  billing_profile: 'embedding_input' as const,
  dimension_options: [64, 128, 256, 512, 768, 1024, 1536, 2048],
  dimension_default: 1024,
  effective_dimension: 1024,
  embedding_dimensions: 1024,
};

const MODELS: AdminModel[] = [
  adminModel({model_id: 'deepseek/deepseek-v4', label: 'DeepSeek V4', capabilities: ['text', 'thinking'],
    model_purpose: 'chat', billing_profile: 'chat_token'}),
  adminModel({model_id: 'qwen/qwen4-max', label: 'Qwen4 Max', capabilities: ['text', 'vision'],
    model_purpose: 'chat', billing_profile: 'chat_token'}),
  adminModel({model_id: 'unknown/legacy-chat', label: '未知模型', capabilities: null,
    model_purpose: 'unknown', billing_profile: 'unknown'}),
  adminModel({
    model_id: 'bailian/text-embedding-v4',
    label: 'Text Embedding V4',
    capabilities: ['embedding'],
    ...embeddingSpec,
  }),
  adminModel({
    model_id: 'bailian/qwen-embed',
    label: 'Qwen Embed',
    capabilities: ['embedding'],
    ...embeddingSpec,
    state: 'missing_price',
  }),
  adminModel({
    model_id: 'bailian/qwen-embed-incomplete',
    label: 'Qwen Embed Incomplete',
    capabilities: ['embedding'],
    model_purpose: 'embedding',
    billing_profile: 'embedding_input',
    dimension_options: [],
    dimension_default: null,
    effective_dimension: null,
    embedding_dimensions: null,
    state: 'embedding_dimension_incomplete',
  }),
  adminModel({model_id: 'bailian/wanx-image', label: 'Wanx Image', capabilities: ['image'],
    model_purpose: 'unknown', billing_profile: 'unknown'}),
  adminModel({model_id: 'bailian/rerank-v1', label: 'Rerank V1', capabilities: ['rerank'],
    model_purpose: 'rerank', billing_profile: 'rerank_input'}),
  adminModel({model_id: 'bailian/decision-model', label: 'Decision Model', capabilities: [],
    model_purpose: 'decision', billing_profile: 'decision_input'}),
  adminModel({model_id: 'bailian/decision-wrong-profile', label: 'Decision Wrong Profile',
    capabilities: [], model_purpose: 'decision', billing_profile: 'chat_token'}),
];

const UNSET_DEFAULTS = {
  version: 0,
  memory_model_id: null,
  embedding_model_id: null,
  rerank_model_id: null,
  decision_model_id: null,
  updated_at: null,
};

const CONFIGURED_DEFAULTS = {
  version: 2,
  memory_model_id: 'deepseek/deepseek-v4',
  embedding_model_id: 'bailian/text-embedding-v4',
  rerank_model_id: 'bailian/rerank-v1',
  decision_model_id: 'bailian/decision-model',
  updated_at: '2026-12-23T01:00:00Z',
};

interface ApiOptions {
  defaults?: unknown;
  models?: unknown;
  defaultsStatus?: number;
  modelsStatus?: number;
  putError?: {status: number; body: Record<string, unknown>};
}

function installApi(options: ApiOptions = {}) {
  let defaults = options.defaults ?? UNSET_DEFAULTS;
  const models = options.models ?? MODELS;
  const putCalls: Array<{
    memory_model_id: string | null;
    embedding_model_id: string | null;
    rerank_model_id: string | null;
    decision_model_id: string | null;
  }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/v1/admin/model-defaults') {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as {
          memory_model_id: string | null;
          embedding_model_id: string | null;
          rerank_model_id: string | null;
          decision_model_id: string | null;
        };
        putCalls.push(body);
        if (options.putError) {
          return jsonResponse(options.putError.status, options.putError.body);
        }
        const current = defaults as {version: number};
        defaults = {...body, version: current.version + 1, updated_at: '2026-12-23T08:00:00Z'};
        return jsonResponse(200, defaults);
      }
      if (options.defaultsStatus && options.defaultsStatus !== 200) {
        return jsonResponse(options.defaultsStatus, {
          status: options.defaultsStatus,
          detail: '读取失败',
        });
      }
      return jsonResponse(200, defaults);
    }
    if (url === '/api/v1/admin/models') {
      if (options.modelsStatus && options.modelsStatus !== 200) {
        return jsonResponse(options.modelsStatus, {
          status: options.modelsStatus,
          detail: '目录读取失败',
        });
      }
      return jsonResponse(200, models);
    }
    return jsonResponse(404, {detail: `unexpected ${url}`});
  });
  vi.stubGlobal('fetch', fetchMock);
  return {fetchMock, putCalls};
}

function renderPage() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <ModelDefaultsPage />
    </QueryClientProvider>,
  );
}

function visibleOptionTexts(): Array<string | null> {
  return [...document.querySelectorAll(
    '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content',
  )].map(element => element.textContent);
}

async function selectOption(label: string, optionTitle: string) {
  const combobox = await screen.findByRole('combobox', {name: label});
  await waitFor(() => expect(combobox).toBeEnabled());
  await userEvent.click(combobox);
  await userEvent.click(await screen.findByTitle(optionTitle));
}

async function hoverHint(name: string | RegExp): Promise<HTMLElement> {
  const trigger = screen.getByRole('img', {name});
  await userEvent.hover(trigger);
  return trigger;
}

async function expectHint(name: string | RegExp, lines: Array<string | RegExp>): Promise<void> {
  const trigger = await hoverHint(name);
  const tooltip = await screen.findByRole('tooltip');
  for (const line of lines) {
    expect(within(tooltip).getByText(line)).toBeInTheDocument();
  }
  await userEvent.unhover(trigger);
  await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('平台默认模型候选筛选', () => {
  it('按 model_purpose 分型：向量须维度规格有效、重排只来自 rerank、unknown 不进入任何候选', () => {
    expect(embeddingModelCandidates(MODELS).map(model => model.model_id)).toEqual([
      'bailian/text-embedding-v4',
      'bailian/qwen-embed',
    ]);
    expect(memoryModelCandidates(MODELS).map(model => model.model_id)).toEqual([
      'deepseek/deepseek-v4',
      'qwen/qwen4-max',
    ]);
    expect(rerankModelCandidates(MODELS).map(model => model.model_id)).toEqual([
      'bailian/rerank-v1',
    ]);
    expect(decisionModelCandidates(MODELS).map(model => model.model_id)).toEqual([
      'bailian/decision-model',
    ]);
    const allCandidateIds = [
      ...memoryModelCandidates(MODELS),
      ...embeddingModelCandidates(MODELS),
      ...rerankModelCandidates(MODELS),
      ...decisionModelCandidates(MODELS),
    ].map(model => model.model_id);
    expect(allCandidateIds).not.toContain('unknown/legacy-chat');
    expect(allCandidateIds).not.toContain('bailian/wanx-image');
  });
});

describe('ModelDefaultsPage', () => {
  it('未配置时显式展示缺失状态与原因，不显示假模型名且禁用保存', async () => {
    installApi();
    renderPage();

    expect(await screen.findByRole('img', {name: '记忆模型状态：未配置'})).toBeInTheDocument();
    expect(screen.getByRole('img', {name: '向量模型状态：未配置'})).toBeInTheDocument();
    expect(screen.getByRole('img', {name: '默认重排模型状态：未配置'})).toBeInTheDocument();
    expect(screen.getByRole('img', {name: '决策模型状态：未配置'})).toBeInTheDocument();
    expect(screen.queryByText('默认模型未配置')).toBeNull();
    await expectHint('记忆模型状态：未配置', ['未配置：账号的记忆写回与记忆整理将被拒绝']);
    await expectHint('向量模型状态：未配置', ['未配置：记忆索引与知识库建库、检索将被拒绝']);
    await expectHint('记忆模型提示', [
      '供记忆写回与记忆整理调用；仅对话模型可选。',
      '未配置记忆模型：账号的记忆写回与记忆整理将被拒绝。',
    ]);
    await expectHint('向量模型提示', [
      '未配置向量模型：记忆索引与知识库建库、检索将被拒绝。',
    ]);
    expect(screen.getAllByText('未配置').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('未设置')).toBeInTheDocument();
    expect(screen.getByText('尚未保存过默认配置')).toBeInTheDocument();
    expect(screen.getByText('未配置记忆模型')).toBeInTheDocument();
    expect(screen.getByText('未配置向量模型')).toBeInTheDocument();
    expect(screen.queryByText('DeepSeek V4')).toBeNull();
    expect(screen.queryByText('Text Embedding V4')).toBeNull();
    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();
    expect(screen.getByRole('button', {name: '重置'})).toBeDisabled();
  });

  it('已配置项展示来源与就绪状态，候选按模型用途筛选', async () => {
    installApi({defaults: CONFIGURED_DEFAULTS});
    renderPage();

    expect(await screen.findByRole('img', {name: '记忆模型状态：可用'})).toBeInTheDocument();
    expect(screen.getByRole('img', {name: '向量模型状态：可用'})).toBeInTheDocument();
    expect(screen.getByRole('img', {name: '默认重排模型状态：可用'})).toBeInTheDocument();
    expect(screen.getByRole('img', {name: '决策模型状态：可用'})).toBeInTheDocument();
    await expectHint('记忆模型状态：可用', ['来源：平台模型 · 就绪状态：可用']);
    await expectHint('向量模型状态：可用', ['来源：平台模型 · 就绪状态：可用']);
    await expectHint('默认重排模型状态：可用', ['来源：平台模型 · 就绪状态：可用']);
    await expectHint('决策模型状态：可用', ['来源：平台模型 · 就绪状态：可用']);
    expect(await screen.findByText('v2')).toBeInTheDocument();
    expect(screen.getAllByText('DeepSeek V4').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Text Embedding V4').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Rerank V1').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('默认模型未配置')).toBeNull();
    expect(screen.queryByText('默认模型不可用')).toBeNull();

    const memorySelect = screen.getByRole('combobox', {name: '记忆模型'});
    await waitFor(() => expect(memorySelect).toBeEnabled());
    await userEvent.click(memorySelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toEqual([
        'DeepSeek V4 deepseek/deepseek-v4',
        'Qwen4 Max qwen/qwen4-max',
      ]),
    );
    await userEvent.keyboard('{Escape}');

    const embeddingSelect = screen.getByRole('combobox', {name: '向量模型'});
    await userEvent.click(embeddingSelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toEqual([
        'Text Embedding V4 bailian/text-embedding-v4 · 向量维度 1024',
        'Qwen Embed 缺价格 bailian/qwen-embed · 向量维度 1024',
      ]),
    );
    await userEvent.keyboard('{Escape}');

    const rerankSelect = screen.getByRole('combobox', {name: '默认重排模型'});
    await userEvent.click(rerankSelect);
    await waitFor(() => expect(visibleOptionTexts()).toEqual(['Rerank V1 bailian/rerank-v1']));
    await userEvent.keyboard('{Escape}');

    const decisionSelect = screen.getByRole('combobox', {name: '决策模型'});
    await userEvent.click(decisionSelect);
    await waitFor(() => expect(visibleOptionTexts()).toEqual(['Decision Model bailian/decision-model']));
    await expectHint('向量模型提示', [
      '以下向量模型未补齐向量维度规格，不进入候选：Qwen Embed Incomplete（bailian/qwen-embed-incomplete）；请先在模型配置补齐维度允许值与默认值。',
    ]);
  });

  it('候选就绪按 default_state 判定，不要求上架（未上架对话/向量模型也可选）', async () => {
    installApi({
      models: [
        adminModel({
          model_id: 'deepseek/off-shelf',
          label: '未上架对话',
          capabilities: ['text'],
          model_purpose: 'chat',
          billing_profile: 'chat_token',
          state: 'pending_config',
          default_state: 'ready',
          is_available: false,
        }),
        adminModel({
          model_id: 'dashscope/emb',
          label: '未上架向量',
          capabilities: ['embedding'],
          ...embeddingSpec,
          state: 'ready',
          default_state: 'ready',
          is_available: false,
        }),
      ],
    });
    renderPage();

    const memorySelect = await screen.findByRole('combobox', {name: '记忆模型'});
    await waitFor(() => expect(memorySelect).toBeEnabled());
    await userEvent.click(memorySelect);
    await waitFor(() => expect(visibleOptionTexts()).toEqual(['未上架对话 deepseek/off-shelf']));
    await userEvent.keyboard('{Escape}');

    const embeddingSelect = screen.getByRole('combobox', {name: '向量模型'});
    await userEvent.click(embeddingSelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toEqual(['未上架向量 dashscope/emb · 向量维度 1024']),
    );
  });

  it('读取中显示加载态并禁用表单与保存', async () => {
    let resolveDefaults: (response: Response) => void = () => {};
    const defaultsPromise = new Promise<Response>(resolve => {
      resolveDefaults = resolve;
    });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/admin/model-defaults') {
        return defaultsPromise;
      }
      if (url === '/api/v1/admin/models') {
        return Promise.resolve(jsonResponse(200, MODELS));
      }
      return Promise.resolve(jsonResponse(404, {}));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage();

    await waitFor(() => expect(document.querySelector('.ant-skeleton')).not.toBeNull());
    expect(screen.getByRole('combobox', {name: '记忆模型'})).toBeDisabled();
    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();

    resolveDefaults(jsonResponse(200, UNSET_DEFAULTS));
    await waitFor(() => expect(screen.getByRole('combobox', {name: '记忆模型'})).toBeEnabled());
  });

  it('选择并保存默认项：请求体仅四个字段，成功后回显新版本与生效提示', async () => {
    const {putCalls, fetchMock} = installApi({defaults: CONFIGURED_DEFAULTS});
    renderPage();

    expect(await screen.findByRole('button', {name: '保存'})).toBeDisabled();
    await selectOption('记忆模型', 'Qwen4 Max（qwen/qwen4-max）');
    expect(await screen.findByText('有未保存的更改')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(putCalls).toHaveLength(1));
    expect(putCalls[0]).toEqual({
      memory_model_id: 'qwen/qwen4-max',
      embedding_model_id: 'bailian/text-embedding-v4',
      rerank_model_id: 'bailian/rerank-v1',
      decision_model_id: 'bailian/decision-model',
    });
    expect(
      await screen.findByText('默认模型已保存（版本 v3），新配置立即生效'),
    ).toBeInTheDocument();
    expect(await screen.findByText('v3')).toBeInTheDocument();
    expect(screen.getAllByText('Qwen4 Max').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('所有更改已保存')).toBeInTheDocument();
    const putCall = (fetchMock.mock.calls as Array<[string, RequestInit]>).find(
      ([, init]) => init?.method === 'PUT',
    );
    expect(putCall?.[0]).toBe('/api/v1/admin/model-defaults');
  });

  it('清空已配置项提交 null 并回落未配置状态', async () => {
    const {putCalls} = installApi({defaults: CONFIGURED_DEFAULTS});
    renderPage();

    const embeddingSelect = await screen.findByRole('combobox', {name: '向量模型'});
    await waitFor(() => expect(embeddingSelect).toBeEnabled());
    const clear = embeddingSelect.closest('.ant-select')?.querySelector('.ant-select-clear');
    expect(clear).not.toBeNull();
    fireEvent.mouseDown(clear as Element);
    fireEvent.click(clear as Element);
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(putCalls).toHaveLength(1));
    expect(putCalls[0]).toEqual({
      memory_model_id: 'deepseek/deepseek-v4',
      embedding_model_id: null,
      rerank_model_id: 'bailian/rerank-v1',
      decision_model_id: 'bailian/decision-model',
    });
    expect(await screen.findByRole('img', {name: '向量模型状态：未配置'})).toBeInTheDocument();
    await expectHint('向量模型提示', [
      '未配置向量模型：记忆索引与知识库建库、检索将被拒绝。',
    ]);
  });

  it('保存失败展示真实原因与错误码语义，不静默成功', async () => {
    const {putCalls} = installApi({
      defaults: CONFIGURED_DEFAULTS,
      putError: {
        status: 409,
        body: {
          status: 409,
          code: 'MODEL_NOT_READY',
          detail: '模型未就绪',
          trace_id: 'trace-notready',
        },
      },
    });
    renderPage();

    await selectOption('记忆模型', 'Qwen4 Max（qwen/qwen4-max）');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('默认模型保存失败')).toBeInTheDocument();
    expect(screen.getByText('模型未就绪')).toBeInTheDocument();
    expect(
      screen.getByText(
        '所选模型不在目录、未就绪或模型用途/计价形态与默认项不匹配（MODEL_NOT_READY） · trace_id: trace-notready',
      ),
    ).toBeInTheDocument();
    expect(putCalls).toHaveLength(1);
    expect(screen.queryByText(/默认模型已保存/)).toBeNull();
    expect(screen.getByText('有未保存的更改')).toBeInTheDocument();
  });

  it('参数被拒时展示 GATEWAY_PARAM_REJECTED 语义', async () => {
    installApi({
      defaults: CONFIGURED_DEFAULTS,
      putError: {
        status: 400,
        body: {
          status: 400,
          code: 'GATEWAY_PARAM_REJECTED',
          detail: '请求字段不被受理',
          trace_id: 'trace-rejected',
        },
      },
    });
    renderPage();

    await selectOption('记忆模型', 'Qwen4 Max（qwen/qwen4-max）');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('请求字段不被受理')).toBeInTheDocument();
    expect(
      screen.getByText('提交字段被服务端拒绝（GATEWAY_PARAM_REJECTED） · trace_id: trace-rejected'),
    ).toBeInTheDocument();
  });

  it.each([
    {name: '默认模型配置', options: {defaultsStatus: 500}, title: '默认模型配置读取失败'},
    {name: '模型目录', options: {modelsStatus: 500}, title: '模型目录读取失败'},
  ])('$name 读取失败显式报错并禁用保存', async ({options, title}) => {
    installApi(options);
    renderPage();

    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByRole('combobox', {name: '记忆模型'})).toBeDisabled();
    expect(screen.getByRole('combobox', {name: '向量模型'})).toBeDisabled();
    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();
  });

  it('候选为空时展示空态说明与前置动作', async () => {
    installApi({models: []});
    renderPage();

    await expectHint('记忆模型提示', [
      '暂无对话模型候选：请先在模型渠道维护 purpose=chat 的模型描述。',
    ]);
    await expectHint('向量模型提示', [
      '暂无向量模型候选：请先在模型渠道维护 purpose=embedding 的模型。',
    ]);
    await expectHint('默认重排模型提示', [
      '暂无重排模型候选：请先在模型渠道维护 purpose=rerank 的模型。',
    ]);
    await expectHint('决策模型提示', [
      '暂无决策模型候选：请先在模型渠道维护 purpose=decision 且 billing_profile=decision_input 的模型。',
    ]);
    const memorySelect = screen.getByRole('combobox', {name: '记忆模型'});
    await waitFor(() => expect(memorySelect).toBeEnabled());
    await userEvent.click(memorySelect);
    expect(
      (await screen.findAllByText('暂无对话模型候选：请先在模型渠道维护 purpose=chat 的模型描述。')).length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();
  });

  it('决策模型第四下拉按决策用途筛选并保存 decision_model_id', async () => {
    const {putCalls} = installApi();
    renderPage();

    expect(await screen.findByRole('img', {name: '决策模型状态：未配置'})).toBeInTheDocument();
    await selectOption('决策模型', 'Decision Model（bailian/decision-model）');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await waitFor(() => expect(putCalls).toHaveLength(1));
    expect(putCalls[0]).toEqual({
      memory_model_id: null,
      embedding_model_id: null,
      rerank_model_id: null,
      decision_model_id: 'bailian/decision-model',
    });
    expect(await screen.findByRole('img', {name: '决策模型状态：可用'})).toBeInTheDocument();
  });

  it('同时存在未配置与不可用项时各自在对应位置给出状态提示', async () => {
    installApi({
      defaults: {
        version: 1,
        memory_model_id: 'gone/removed-model',
        embedding_model_id: null,
        rerank_model_id: null,
        updated_at: '2026-12-23T01:00:00Z',
      },
    });
    renderPage();

    expect(await screen.findByRole('img', {name: '记忆模型状态：不在模型目录'})).toBeInTheDocument();
    expect(screen.getByRole('img', {name: '向量模型状态：未配置'})).toBeInTheDocument();
    await expectHint('记忆模型状态：不在模型目录', ['不在模型目录']);
    await expectHint('记忆模型提示', [
      '记忆模型「gone/removed-model」不在模型目录中，请重新选择。',
    ]);
    await expectHint('向量模型提示', [
      '未配置向量模型：记忆索引与知识库建库、检索将被拒绝。',
    ]);
  });

  it('默认项不在目录或未就绪时显式提示原因', async () => {
    installApi({
      defaults: {
        version: 1,
        memory_model_id: 'gone/removed-model',
        embedding_model_id: 'bailian/qwen-embed',
        rerank_model_id: null,
        updated_at: '2026-12-23T01:00:00Z',
      },
    });
    renderPage();

    expect(await screen.findByRole('img', {name: '记忆模型状态：不在模型目录'})).toBeInTheDocument();
    expect(screen.getByRole('img', {name: '向量模型状态：缺价格'})).toBeInTheDocument();
    await expectHint('记忆模型状态：不在模型目录', ['不在模型目录', '请重新选择模型或补齐模型配置。']);
    await expectHint('记忆模型提示', [
      '记忆模型「gone/removed-model」不在模型目录中，请重新选择。',
    ]);
    await expectHint('向量模型提示', [
      '向量模型「Qwen Embed」当前不可用（缺价格），请重新选择或补齐模型配置。',
    ]);
    await expectHint('向量模型状态：缺价格', [
      '来源：平台模型 · 就绪状态：缺价格',
      '请重新选择或补齐模型配置。',
    ]);

    const embeddingSelect = screen.getByRole('combobox', {name: '向量模型'});
    await waitFor(() => expect(embeddingSelect).toBeEnabled());
    await userEvent.click(embeddingSelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toContain('Qwen Embed 缺价格 bailian/qwen-embed · 向量维度 1024'),
    );
  });

  it('价格版本待重发等后端原因通过状态图标悬浮展示', async () => {
    const reason = '价格版本计价形态与模型描述不一致（历史版本须按当前描述重新发布）';
    installApi({
      defaults: CONFIGURED_DEFAULTS,
      models: MODELS.map(model => (
        model.model_id === 'deepseek/deepseek-v4'
          ? {
            ...model,
            state: 'price_profile_mismatch' as const,
            default_state: 'price_profile_mismatch' as const,
            default_reason: reason,
            state_reason: reason,
          }
          : model
      )),
    });
    renderPage();

    expect(
      await screen.findByRole('img', {name: '记忆模型状态：价格版本待重发'}),
    ).toBeInTheDocument();
    await expectHint('记忆模型状态：价格版本待重发', [
      '来源：平台模型 · 就绪状态：价格版本待重发',
      reason,
      '请重新选择或补齐模型配置。',
    ]);
    await expectHint('记忆模型提示', [
      `记忆模型「DeepSeek V4」当前不可用（${reason}），请重新选择或补齐模型配置。`,
    ]);
  });

  it('已选默认向量模型维度变为未补齐时如实展示不可用原因，且不进入候选', async () => {
    installApi({
      defaults: {
        version: 1,
        memory_model_id: 'deepseek/deepseek-v4',
        embedding_model_id: 'bailian/qwen-embed-incomplete',
        rerank_model_id: null,
        updated_at: '2026-12-23T01:00:00Z',
      },
    });
    renderPage();

    expect(await screen.findByRole('img', {name: '向量模型状态：向量维度未补齐'})).toBeInTheDocument();
    await expectHint('向量模型状态：向量维度未补齐', [
      '来源：平台模型 · 就绪状态：向量维度未补齐',
      '向量维度未补齐，不可用于向量用途、不路由不计费；请先在模型配置补齐向量维度',
    ]);
    await expectHint('向量模型提示', [
      '向量模型「Qwen Embed Incomplete」当前不可用（向量维度未补齐，不可用于向量用途、不路由不计费；请先在模型配置补齐向量维度），请重新选择或补齐模型配置。',
      '以下向量模型未补齐向量维度规格，不进入候选：Qwen Embed Incomplete（bailian/qwen-embed-incomplete）；请先在模型配置补齐维度允许值与默认值。',
    ]);

    const embeddingSelect = screen.getByRole('combobox', {name: '向量模型'});
    await waitFor(() => expect(embeddingSelect).toBeEnabled());
    expect(embeddingSelect.closest('.ant-select')).toHaveTextContent(
      'Qwen Embed Incomplete 向量维度未补齐',
    );
    await userEvent.click(embeddingSelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toEqual([
        'Text Embedding V4 bailian/text-embedding-v4 · 向量维度 1024',
        'Qwen Embed 缺价格 bailian/qwen-embed · 向量维度 1024',
      ]),
    );
  });

  it('版本冲突按错误码映射文案并提供刷新动作，刷新保留未保存选择且回显最新版本', async () => {
    let defaults = {...CONFIGURED_DEFAULTS};
    let putAttempt = 0;
    const putBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/admin/model-defaults') {
        if (init?.method === 'PUT') {
          putBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          putAttempt += 1;
          if (putAttempt === 1) {
            return jsonResponse(409, {
              status: 409,
              code: 'MODEL_DEFAULTS_VERSION_CONFLICT',
              detail: '默认模型配置版本冲突（他人已更新，请刷新后重试）',
              trace_id: 'trace-conflict',
            });
          }
          defaults = {
            ...(JSON.parse(String(init.body)) as Record<string, unknown>),
            version: 4,
            updated_at: '2026-12-23T09:00:00Z',
          } as typeof defaults;
          return jsonResponse(200, defaults);
        }
        return jsonResponse(200, defaults);
      }
      if (url === '/api/v1/admin/models') {
        return jsonResponse(200, MODELS);
      }
      return jsonResponse(404, {});
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage();

    await selectOption('记忆模型', 'Qwen4 Max（qwen/qwen4-max）');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('默认模型配置已被他人更新，请刷新后重试')).toBeInTheDocument();
    expect(
      screen.getByText('默认模型配置版本冲突（他人已更新，请刷新后重试）'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '默认模型配置已被他人更新，请刷新后重试（MODEL_DEFAULTS_VERSION_CONFLICT） · trace_id: trace-conflict',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/默认模型已保存/)).toBeNull();
    expect(putBodies).toHaveLength(1);
    expect(screen.getByText('有未保存的更改')).toBeInTheDocument();

    // 服务端已被他人更新为版本 3
    defaults = {
      version: 3,
      memory_model_id: 'deepseek/deepseek-v4',
      embedding_model_id: 'bailian/qwen-embed',
      rerank_model_id: 'bailian/rerank-v1',
      decision_model_id: 'bailian/decision-model',
      updated_at: '2026-12-23T08:30:00Z',
    };
    await userEvent.click(screen.getByRole('button', {name: '刷新最新配置'}));

    expect(await screen.findByText('v3')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('默认模型配置已被他人更新，请刷新后重试')).toBeNull(),
    );
    expect(screen.getByRole('combobox', {name: '记忆模型'}).closest('.ant-select')).toHaveTextContent(
      'Qwen4 Max',
    );
    expect(screen.getByText('有未保存的更改')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await waitFor(() => expect(putBodies).toHaveLength(2));
    expect(putBodies[1]).toEqual({
      memory_model_id: 'qwen/qwen4-max',
      embedding_model_id: 'bailian/text-embedding-v4',
      rerank_model_id: 'bailian/rerank-v1',
      decision_model_id: 'bailian/decision-model',
    });
    expect(await screen.findByText('默认模型已保存（版本 v4），新配置立即生效')).toBeInTheDocument();
  });

  it('重置恢复已保存值并恢复未改动禁用态', async () => {
    installApi({defaults: CONFIGURED_DEFAULTS});
    renderPage();

    await selectOption('记忆模型', 'Qwen4 Max（qwen/qwen4-max）');
    expect(await screen.findByText('有未保存的更改')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '重置'}));

    expect(await screen.findByText('所有更改已保存')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();
    expect(screen.getByRole('combobox', {name: '记忆模型'}).closest('.ant-select'))
      .toHaveTextContent('DeepSeek V4');
  });
});
