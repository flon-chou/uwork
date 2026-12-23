import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {AdminModel} from '@/api/model';
import ModelDefaultsPage from '../ModelDefaultsPage';
import {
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
    model_kind: 'chat',
    pricing_scheme: 'token_four_dim',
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

const MODELS: AdminModel[] = [
  adminModel({model_id: 'deepseek/deepseek-v4', label: 'DeepSeek V4', capabilities: ['text', 'thinking']}),
  adminModel({model_id: 'qwen/qwen4-max', label: 'Qwen4 Max', capabilities: ['text', 'vision']}),
  adminModel({model_id: 'unknown/legacy-chat', label: '旧对话模型', capabilities: null}),
  adminModel({
    model_id: 'bailian/text-embedding-v4',
    label: 'Text Embedding V4',
    capabilities: ['embedding'],
    embedding_dimensions: 1024,
  }),
  adminModel({
    model_id: 'bailian/qwen-embed',
    label: 'Qwen Embed',
    capabilities: ['embedding'],
    embedding_dimensions: 1024,
    state: 'missing_price',
  }),
  adminModel({
    model_id: 'bailian/qwen-embed-incomplete',
    label: 'Qwen Embed Incomplete',
    capabilities: ['embedding'],
    embedding_dimensions: null,
    state: 'embedding_dimension_incomplete',
  }),
  adminModel({model_id: 'bailian/wanx-image', label: 'Wanx Image', capabilities: ['image']}),
  adminModel({
    model_id: 'bailian/rerank-v1',
    label: 'Rerank V1',
    capabilities: ['rerank'],
    model_kind: 'rerank',
    pricing_scheme: 'input_token_only',
  }),
];

const UNSET_DEFAULTS = {
  version: 0,
  memory_model_id: null,
  embedding_model_id: null,
  rerank_model_id: null,
  updated_at: null,
};

const CONFIGURED_DEFAULTS = {
  version: 2,
  memory_model_id: 'deepseek/deepseek-v4',
  embedding_model_id: 'bailian/text-embedding-v4',
  rerank_model_id: 'bailian/rerank-v1',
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
  }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/v1/admin/model-defaults') {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as {
          memory_model_id: string | null;
          embedding_model_id: string | null;
          rerank_model_id: string | null;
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

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('平台默认模型候选筛选', () => {
  it('向量模型按 embedding 且维度已补齐筛出，记忆模型排除向量与重排模型且保留未标注能力的行', () => {
    expect(embeddingModelCandidates(MODELS).map(model => model.model_id)).toEqual([
      'bailian/text-embedding-v4',
      'bailian/qwen-embed',
    ]);
    expect(memoryModelCandidates(MODELS).map(model => model.model_id)).toEqual([
      'deepseek/deepseek-v4',
      'qwen/qwen4-max',
      'unknown/legacy-chat',
    ]);
    expect(rerankModelCandidates(MODELS).map(model => model.model_id)).toEqual([
      'bailian/rerank-v1',
    ]);
  });

  it('双能力标签模型按 embedding 优先归入向量候选，不进入重排候选', () => {
    const dual = adminModel({
      model_id: 'dual/model',
      capabilities: ['embedding', 'rerank'],
      embedding_dimensions: 1024,
    });
    expect(embeddingModelCandidates([dual]).map(model => model.model_id)).toEqual(['dual/model']);
    expect(rerankModelCandidates([dual])).toEqual([]);
    expect(memoryModelCandidates([dual])).toEqual([]);
  });
});

describe('ModelDefaultsPage', () => {
  it('未配置时显式展示缺失状态与原因，不显示假模型名且禁用保存', async () => {
    installApi();
    renderPage();

    expect(await screen.findByText('默认模型未配置')).toBeInTheDocument();
    expect(
      screen.getByText(/未配置记忆模型：账号的记忆写回与记忆整理将被拒绝/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/未配置向量模型：记忆索引与知识库建库、检索将被拒绝/),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(/未配置重排模型：知识库检索不启用重排（按向量序返回）/).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('未配置').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText('未配置：账号的记忆写回与记忆整理将被拒绝')).toBeInTheDocument();
    expect(screen.getByText('未配置：记忆索引与知识库建库、检索将被拒绝')).toBeInTheDocument();
    expect(
      screen.getByText('未配置重排模型：知识库检索不启用重排（按向量序返回）'),
    ).toBeInTheDocument();
    expect(screen.getByText('未设置')).toBeInTheDocument();
    expect(screen.getByText('尚未保存过默认配置')).toBeInTheDocument();
    expect(screen.getByText('未配置记忆模型')).toBeInTheDocument();
    expect(screen.getByText('未配置向量模型')).toBeInTheDocument();
    expect(screen.getByText('未配置重排模型')).toBeInTheDocument();
    expect(screen.queryByText('DeepSeek V4')).toBeNull();
    expect(screen.queryByText('Text Embedding V4')).toBeNull();
    expect(screen.queryByText('Rerank V1')).toBeNull();
    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();
    expect(screen.getByRole('button', {name: '重置'})).toBeDisabled();
  });

  it('已配置项展示来源与就绪状态，候选按能力标签筛选', async () => {
    installApi({defaults: CONFIGURED_DEFAULTS});
    renderPage();

    expect(await screen.findAllByText('来源：平台模型 · 就绪状态：可用')).toHaveLength(3);
    expect(await screen.findByText('v2')).toBeInTheDocument();
    expect(screen.getByText('DeepSeek V4')).toBeInTheDocument();
    expect(screen.getByText('Text Embedding V4')).toBeInTheDocument();
    expect(screen.getByText('Rerank V1')).toBeInTheDocument();
    expect(screen.queryByText('默认模型未配置')).toBeNull();
    expect(screen.queryByText('默认模型不可用')).toBeNull();

    const memorySelect = screen.getByRole('combobox', {name: '记忆模型'});
    await waitFor(() => expect(memorySelect).toBeEnabled());
    await userEvent.click(memorySelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toEqual([
        'DeepSeek V4（deepseek/deepseek-v4）',
        'Qwen4 Max（qwen/qwen4-max）',
        '旧对话模型（unknown/legacy-chat）',
      ]),
    );
    await userEvent.keyboard('{Escape}');

    const embeddingSelect = screen.getByRole('combobox', {name: '向量模型'});
    await userEvent.click(embeddingSelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toEqual([
        'Text Embedding V4（bailian/text-embedding-v4，向量维度 1024）',
        'Qwen Embed（bailian/qwen-embed，向量维度 1024，缺价格）',
      ]),
    );
    expect(
      screen.getByText(
        '以下向量模型未补齐向量维度，不进入候选：Qwen Embed Incomplete（bailian/qwen-embed-incomplete）；请先在模型配置补齐向量维度。',
      ),
    ).toBeInTheDocument();

    const rerankSelect = screen.getByRole('combobox', {name: '重排模型'});
    await userEvent.click(rerankSelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toEqual(['Rerank V1（bailian/rerank-v1）']),
    );
    await userEvent.keyboard('{Escape}');
  });

  it('重排模型候选可独立保存，PUT 请求体含三项默认模型', async () => {
    const {putCalls} = installApi({defaults: UNSET_DEFAULTS});
    renderPage();

    const memorySelect = await screen.findByRole('combobox', {name: '记忆模型'});
    await waitFor(() => expect(memorySelect).toBeEnabled());
    await selectOption('重排模型', 'Rerank V1（bailian/rerank-v1）');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(putCalls).toHaveLength(1));
    expect(putCalls[0]).toEqual({
      memory_model_id: null,
      embedding_model_id: null,
      rerank_model_id: 'bailian/rerank-v1',
    });
  });

  it('候选就绪按 default_state 判定，不要求上架（未上架对话/向量模型也可选）', async () => {
    installApi({
      models: [
        adminModel({
          model_id: 'deepseek/off-shelf',
          label: '未上架对话',
          capabilities: ['text'],
          state: 'pending_config',
          default_state: 'ready',
          is_available: false,
        }),
        adminModel({
          model_id: 'dashscope/emb',
          label: '未上架向量',
          capabilities: ['embedding'],
          embedding_dimensions: 1024,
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
    await waitFor(() => expect(visibleOptionTexts()).toEqual(['未上架对话（deepseek/off-shelf）']));
    await userEvent.keyboard('{Escape}');

    const embeddingSelect = screen.getByRole('combobox', {name: '向量模型'});
    await userEvent.click(embeddingSelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toEqual(['未上架向量（dashscope/emb，向量维度 1024）']),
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

  it('选择并保存默认项：请求体仅两个字段，成功后回显新版本与生效提示', async () => {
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
    });
    expect(
      await screen.findByText('默认模型已保存（版本 v3），新配置立即生效'),
    ).toBeInTheDocument();
    expect(await screen.findByText('v3')).toBeInTheDocument();
    expect(screen.getByText('Qwen4 Max')).toBeInTheDocument();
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
    });
    expect(await screen.findByText('默认模型未配置')).toBeInTheDocument();
    expect(
      screen.getByText(/未配置向量模型：记忆索引与知识库建库、检索将被拒绝/),
    ).toBeInTheDocument();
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
    expect(
      screen.getByText(
        '模型未就绪；所选模型不在目录、类型不符或未就绪（含向量模型维度未补齐）（MODEL_NOT_READY），trace_id: trace-notready',
      ),
    ).toBeInTheDocument();
    expect(putCalls).toHaveLength(1);
    expect(screen.queryByText(/默认模型已保存/)).toBeNull();
    expect(screen.getByText('有未保存的更改')).toBeInTheDocument();
  });

  it('默认模型类型不符时展示服务端原因与 MODEL_NOT_READY 语义', async () => {
    installApi({
      defaults: {...CONFIGURED_DEFAULTS, rerank_model_id: null},
      putError: {
        status: 409,
        body: {
          status: 409,
          code: 'MODEL_NOT_READY',
          detail: '模型未就绪：模型类型不符：需要 RERANK',
          reason: '模型类型不符：需要 RERANK',
          model_state: 'kind_mismatch',
          trace_id: 'trace-kind',
        },
      },
    });
    renderPage();

    await selectOption('重排模型', 'Rerank V1（bailian/rerank-v1）');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(
      await screen.findByText(
        '模型未就绪：模型类型不符：需要 RERANK；所选模型不在目录、类型不符或未就绪（含向量模型维度未补齐）（MODEL_NOT_READY），trace_id: trace-kind',
      ),
    ).toBeInTheDocument();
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

    expect(
      await screen.findByText(
        '请求字段不被受理；提交字段被服务端拒绝（GATEWAY_PARAM_REJECTED），trace_id: trace-rejected',
      ),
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

    expect(
      await screen.findByText(/暂无对话模型候选：请先在模型配置中添加具备对话能力的模型/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/暂无向量模型候选：请先在模型渠道添加能力标签含「向量模型」的模型/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/暂无重排模型候选：请先在模型渠道添加能力标签含『重排模型』的模型/),
    ).toBeInTheDocument();
    const memorySelect = screen.getByRole('combobox', {name: '记忆模型'});
    await waitFor(() => expect(memorySelect).toBeEnabled());
    await userEvent.click(memorySelect);
    expect((await screen.findAllByText('暂无可选模型')).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();
  });

  it('默认项不在目录或未就绪时显式提示原因', async () => {
    installApi({
      defaults: {
        version: 1,
        memory_model_id: 'gone/removed-model',
        embedding_model_id: 'bailian/qwen-embed',
        rerank_model_id: 'gone/removed-rerank',
        updated_at: '2026-12-23T01:00:00Z',
      },
    });
    renderPage();

    expect(await screen.findByText('默认模型不可用')).toBeInTheDocument();
    expect(
      screen.getByText(/记忆模型「gone\/removed-model」不在模型目录中，请重新选择/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/向量模型「Qwen Embed」当前不可用（缺价格），请重新选择或补齐模型配置/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/重排模型「gone\/removed-rerank」不在模型目录中，请重新选择/),
    ).toBeInTheDocument();
    expect(screen.getAllByText('不在模型目录').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('来源：平台模型 · 就绪状态：缺价格')).toBeInTheDocument();

    const embeddingSelect = screen.getByRole('combobox', {name: '向量模型'});
    await waitFor(() => expect(embeddingSelect).toBeEnabled());
    await userEvent.click(embeddingSelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toContain('Qwen Embed（bailian/qwen-embed，向量维度 1024，缺价格）'),
    );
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

    expect(await screen.findByText('默认模型不可用')).toBeInTheDocument();
    expect(
      screen.getByText(
        /向量模型「Qwen Embed Incomplete」当前不可用（向量维度未补齐，不可用于向量用途、不路由不计费；请先在模型配置补齐向量维度）/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('来源：平台模型 · 就绪状态：向量维度未补齐')).toBeInTheDocument();
    expect(
      screen.getByText(
        '以下向量模型未补齐向量维度，不进入候选：Qwen Embed Incomplete（bailian/qwen-embed-incomplete）；请先在模型配置补齐向量维度。',
      ),
    ).toBeInTheDocument();

    const embeddingSelect = screen.getByRole('combobox', {name: '向量模型'});
    await waitFor(() => expect(embeddingSelect).toBeEnabled());
    expect(embeddingSelect.closest('.ant-select')).toHaveTextContent(
      'Qwen Embed Incomplete（bailian/qwen-embed-incomplete，向量维度未补齐）',
    );
    await userEvent.click(embeddingSelect);
    await waitFor(() =>
      expect(visibleOptionTexts()).toEqual([
        'Text Embedding V4（bailian/text-embedding-v4，向量维度 1024）',
        'Qwen Embed（bailian/qwen-embed，向量维度 1024，缺价格）',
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
      screen.getByText(
        '默认模型配置版本冲突（他人已更新，请刷新后重试）；默认模型配置已被他人更新，请刷新后重试（MODEL_DEFAULTS_VERSION_CONFLICT），trace_id: trace-conflict',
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
      updated_at: '2026-12-23T08:30:00Z',
    };
    await userEvent.click(screen.getByRole('button', {name: '刷新最新配置'}));

    expect(await screen.findByText('v3')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('默认模型配置已被他人更新，请刷新后重试')).toBeNull(),
    );
    expect(screen.getByRole('combobox', {name: '记忆模型'}).closest('.ant-select')).toHaveTextContent(
      'Qwen4 Max（qwen/qwen4-max）',
    );
    expect(screen.getByText('有未保存的更改')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await waitFor(() => expect(putBodies).toHaveLength(2));
    expect(putBodies[1]).toEqual({
      memory_model_id: 'qwen/qwen4-max',
      embedding_model_id: 'bailian/text-embedding-v4',
      rerank_model_id: 'bailian/rerank-v1',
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
      .toHaveTextContent('DeepSeek V4（deepseek/deepseek-v4）');
  });
});
