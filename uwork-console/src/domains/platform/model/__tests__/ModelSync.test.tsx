import {fireEvent, render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {afterEach, expect, it, vi} from 'vitest';
import ModelResyncButton from '../ModelResyncButton';
import WindowOverrideCell from '../WindowOverrideCell';
import {MODEL_CAPABILITY_OPTIONS} from '../modelCapabilities';
import {ADDED_COLUMNS, CANDIDATE_COLUMNS} from '../channelLayout';

afterEach(() => vi.unstubAllGlobals());

it('14 项能力标签与两表列宽完整', () => {
  expect(MODEL_CAPABILITY_OPTIONS).toHaveLength(14);
  expect(MODEL_CAPABILITY_OPTIONS.map(option => option.value)).not.toContain('multimodal');
  expect(MODEL_CAPABILITY_OPTIONS.map(option => option.value)).not.toContain('speech');
  expect(Object.values(CANDIDATE_COLUMNS).reduce((a, b) => a + b, 0)).toBe(832);
  expect(Object.values(ADDED_COLUMNS).reduce((a, b) => a + b, 0)).toBe(832);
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

it('窗口展示上游值并支持运营补齐及清除', async () => {
  const save = vi.fn(async (_value: number | null) => true);
  render(<WindowOverrideCell label="上下文窗口 fixture" value={1000000} source="upstream" disabled={false} onSave={save} />);
  const input = screen.getByRole('spinbutton', {name: '上下文窗口 fixture'});
  expect(screen.getByText('上游同步')).toBeInTheDocument();
  fireEvent.change(input, {target: {value: '64000'}});
  fireEvent.blur(input);
  await waitFor(() => expect(save).toHaveBeenCalledWith(64000));
  fireEvent.change(input, {target: {value: ''}});
  fireEvent.blur(input);
  await waitFor(() => expect(save).toHaveBeenCalledWith(null));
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
