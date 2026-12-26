import {fireEvent, render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {afterEach, expect, it, vi} from 'vitest';
import ModelResyncButton from '../ModelResyncButton';
import WindowOverrideCell from '../WindowOverrideCell';
import {MODEL_CAPABILITY_OPTIONS} from '../modelCapabilities';
import {ADDED_COLUMNS, CANDIDATE_COLUMNS, CHANNEL_CONTENT_WIDTH} from '../channelLayout';

afterEach(() => vi.unstubAllGlobals());

it('14 项能力标签与两表列宽完整', () => {
  expect(MODEL_CAPABILITY_OPTIONS).toHaveLength(14);
  expect(MODEL_CAPABILITY_OPTIONS.map(option => option.value)).not.toContain('multimodal');
  expect(MODEL_CAPABILITY_OPTIONS.map(option => option.value)).not.toContain('speech');
  expect(Object.values(CANDIDATE_COLUMNS).reduce((a, b) => a + b, 0)).toBe(CHANNEL_CONTENT_WIDTH);
  expect(Object.values(ADDED_COLUMNS).reduce((a, b) => a + b, 0)).toBe(CHANNEL_CONTENT_WIDTH);
  expect('platform' in CANDIDATE_COLUMNS).toBe(false);
});

it('重新同步展示差异，未确认前不应用，确认只提交选中项', async () => {
  const requests: {url: string; body?: string}[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({url, body: init?.body as string | undefined});
    if (url.endsWith('/resync')) return new Response(JSON.stringify({diffs: [{
      id: 'diff1', model_id: 'dashscope/MiniMax/MiniMax-M4', status: 'pending', items: [
        {field: 'context_window', before: 64000, after: 1000000, operator_maintained: true},
        {field: 'max_output_tokens', before: 4000, after: 131072, operator_maintained: false},
      ],
    }], missing_models: []}), {status: 200, headers: {'Content-Type': 'application/json'}});
    return new Response('{}', {status: 200, headers: {'Content-Type': 'application/json'}});
  }));
  const onSynced = vi.fn();
  render(<ModelResyncButton channelId="ch1" onSynced={onSynced} />);
  await userEvent.click(screen.getByRole('button', {name: '重新同步'}));
  expect(await screen.findByText('保留运营值')).toBeInTheDocument();
  expect(requests).toHaveLength(1);
  // 全选全部差异一次勾选所有未选项
  await userEvent.click(screen.getByRole('checkbox', {name: '全选全部差异'}));
  await userEvent.click(screen.getByRole('checkbox', {name: '全选全部差异'}));
  await userEvent.click(screen.getByRole('checkbox', {name: 'dashscope/MiniMax/MiniMax-M4 上下文窗口'}));
  await userEvent.click(screen.getByRole('button', {name: '确认所选'}));
  await waitFor(() => expect(onSynced).toHaveBeenCalled());
  expect(requests[1].url).toBe('/api/v1/admin/model-sync-diffs/diff1/confirm');
  expect(JSON.parse(requests[1].body!)).toEqual({fields: ['context_window']});
});

it('整渠道重新同步列出上游未返回的模型，其余差异仍可确认', async () => {
  const requests: {url: string; body?: string}[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({url, body: init?.body as string | undefined});
    if (url.endsWith('/resync')) return new Response(JSON.stringify({
      diffs: [{id: 'diff1', model_id: 'dashscope/qwen-a', status: 'pending', items: [
        {field: 'context_window', before: 64000, after: 1000000, operator_maintained: false},
      ]}],
      missing_models: [{model_id: 'dashscope/manual-b', upstream_model_id: 'manual-b'}],
    }), {status: 200, headers: {'Content-Type': 'application/json'}});
    return new Response('{}', {status: 200, headers: {'Content-Type': 'application/json'}});
  }));
  const onSynced = vi.fn();
  render(<ModelResyncButton channelId="ch1" onSynced={onSynced} />);
  await userEvent.click(screen.getByRole('button', {name: '重新同步'}));
  expect(await screen.findByText(/上游列表未返回 1 个模型.*dashscope\/manual-b/)).toBeInTheDocument();
  expect(requests[0].url).toBe('/api/v1/admin/channels/ch1/models/resync');
  await userEvent.click(screen.getByRole('checkbox', {name: 'dashscope/qwen-a 上下文窗口'}));
  await userEvent.click(screen.getByRole('button', {name: '确认所选'}));
  await waitFor(() => expect(onSynced).toHaveBeenCalled());
  expect(requests).toHaveLength(2);
  expect(JSON.parse(requests[1].body!)).toEqual({fields: ['context_window']});
});

it('窗口单元格为受控草稿：编辑与清空只回调草稿值，不直接保存', async () => {
  const onChange = vi.fn();
  render(<WindowOverrideCell label="上下文窗口 fixture" value={1000000} source="upstream" dirty={false} disabled={false} onChange={onChange} />);
  const input = screen.getByRole('spinbutton', {name: '上下文窗口 fixture'});
  expect(screen.getByText('上游同步')).toBeInTheDocument();
  fireEvent.change(input, {target: {value: '64000'}});
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(64000));
  fireEvent.change(input, {target: {value: ''}});
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
});

it('重新同步无差异时不展示空模型行并提示上游无变化', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    diffs: [
      {id: 'diff-empty', model_id: 'dashscope/qwen4-max', status: 'pending', items: []},
      {id: 'diff-empty-2', model_id: 'dashscope/kimi-k3.1-pro', status: 'pending', items: []},
    ],
    missing_models: [],
  }), {status: 200, headers: {'Content-Type': 'application/json'}})));
  render(<ModelResyncButton channelId="ch1" onSynced={() => {}} />);
  await userEvent.click(screen.getByRole('button', {name: '重新同步'}));
  expect(await screen.findByText('上游无变化')).toBeInTheDocument();
  expect(screen.queryByRole('dialog', {name: '确认上游变化'})).not.toBeInTheDocument();
  expect(screen.queryByText('dashscope/qwen4-max')).not.toBeInTheDocument();
});

it('重新同步价格差异以摘要展示', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/resync')) return new Response(JSON.stringify({diffs: [{
      id: 'diff-p', model_id: 'dashscope/qwen4-max', status: 'pending', items: [{
        field: 'prices', before: null, operator_maintained: false,
        after: {
          currency: 'CNY', price_unit: '每百万tokens',
          input_uncached: {state: 'priced', price: '10'},
          cache_read: {state: 'priced', price: '0.5'},
          cache_write: {state: 'priced', price: '20'},
          output: {state: 'priced', price: '30'},
          thinking_output_price: null, tiers: [], time_bands: [{band_name: '忙时（上午）'}],
        },
      }],
    }], missing_models: []}), {status: 200, headers: {'Content-Type': 'application/json'}});
    return new Response('{}', {status: 200, headers: {'Content-Type': 'application/json'}});
  }));
  render(<ModelResyncButton channelId="ch1" onSynced={() => {}} />);
  await userEvent.click(screen.getByRole('button', {name: '重新同步'}));
  expect(await screen.findByText('供应商原价')).toBeInTheDocument();
  expect(screen.getByText('未发布')).toBeInTheDocument();
  expect(screen.getByText(/输入 10，缓存命中 0\.5，缓存写入 20，输出 30.*1 个忙时时段/)).toBeInTheDocument();
});

it('重新同步失败按标准与非标准错误体展示', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({status: 404, code: 'GATEWAY_MODEL_NOT_FOUND', detail: '渠道模型不存在', trace_id: 'trstd123456'}), {status: 404, headers: {'Content-Type': 'application/json'}}))
    .mockResolvedValueOnce(new Response('upstream gateway', {status: 502})));
  render(<ModelResyncButton channelId="ch1" onSynced={() => {}} />);
  await userEvent.click(screen.getByRole('button', {name: '重新同步'}));
  expect(await screen.findByText('渠道模型不存在（GATEWAY_MODEL_NOT_FOUND，trace_id: trstd123456）')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', {name: '重新同步'}));
  expect(await screen.findByText('重新同步失败（HTTP 502）')).toBeInTheDocument();
});
