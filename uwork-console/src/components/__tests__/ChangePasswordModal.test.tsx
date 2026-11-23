// 修改密码弹层（US-PLT-18；console-ui.md §5.3；运营端双入口计划 T7 组件测试）：三字段与确认一致性
// 校验、请求体只含旧/新密码、成功后提示并引导重新登录（清运营域令牌、回运营入口）、失败不静默。
// 后端判据见 AdminPasswordIT。

import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import ChangePasswordModal from '../ChangePasswordModal';

const CHANGE_URL = '/api/v1/admin/me/password';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function stubApi(responses: {status: number; body: unknown}[]) {
  let index = 0;
  const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => {
    const response = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return Promise.resolve(jsonResponse(response.status, response.body));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function requestOf(fetchMock: ReturnType<typeof stubApi>) {
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return {
    url: String(url),
    method: init.method,
    body: JSON.parse(String(init.body)) as Record<string, unknown>,
  };
}

/** 固定当前路径（运营入口）并捕获整页跳转。 */
function stubLocation() {
  const assign = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: {pathname: '/ops/overview', assign},
  });
  return assign;
}

async function fill(oldPassword: string, newPassword: string, confirmPassword: string) {
  await userEvent.type(screen.getByLabelText('旧密码'), oldPassword);
  await userEvent.type(screen.getByLabelText('新密码'), newPassword);
  await userEvent.type(screen.getByLabelText('确认新密码'), confirmPassword);
}

describe('ChangePasswordModal', () => {
  const onCancel = vi.fn();
  let assign: ReturnType<typeof stubLocation>;

  beforeEach(() => {
    vi.unstubAllGlobals();
    onCancel.mockClear();
    assign = stubLocation();
    window.localStorage.clear();
    window.localStorage.setItem('console_ops_access_token', 'tok-ops');
    window.localStorage.setItem('console_access_token', 'tok-user');
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: {pathname: '/', assign: vi.fn()},
    });
    window.localStorage.clear();
  });

  it('三字段齐备；两次新密码不一致时不发请求', async () => {
    const fetchMock = stubApi([{status: 200, body: {password_changed: true}}]);
    render(<ChangePasswordModal open onCancel={onCancel} />);
    expect(screen.getByText('修改密码')).toBeInTheDocument();
    await fill('old-pass-phrase', 'moon-river-north', 'moon-river-south');
    await userEvent.click(screen.getByRole('button', {name: '确认修改'}));
    expect(await screen.findByText('两次输入的新密码不一致')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('提交只外发旧/新密码；成功后提示、关闭并引导重新登录（只清运营域令牌）', async () => {
    const fetchMock = stubApi([{status: 200, body: {password_changed: true}}]);
    render(<ChangePasswordModal open onCancel={onCancel} />);
    await fill('old-pass-phrase', 'moon-river-north', 'moon-river-north');
    await userEvent.click(screen.getByRole('button', {name: '确认修改'}));
    expect(await screen.findByText('密码已修改（即时生效），请重新登录')).toBeInTheDocument();
    const request = requestOf(fetchMock);
    expect(request.url).toBe(CHANGE_URL);
    expect(request.method).toBe('PUT');
    expect(request.body).toEqual({old_password: 'old-pass-phrase', new_password: 'moon-river-north'});
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
    // 引导重新登录：清运营域令牌并回运营入口登录页；企业域令牌不动
    expect(window.localStorage.getItem('console_ops_access_token')).toBeNull();
    expect(window.localStorage.getItem('console_access_token')).toBe('tok-user');
    expect(assign).toHaveBeenCalledWith('/ops/login');
  });

  it('旧密码错误（401）：原样呈现服务端文案，弹层保持打开', async () => {
    stubFetchFailure(401, 'AUTH_INVALID_CREDENTIALS', '旧密码错误');
    render(<ChangePasswordModal open onCancel={onCancel} />);
    await fill('wrong-old-pass', 'moon-river-north', 'moon-river-north');
    await userEvent.click(screen.getByRole('button', {name: '确认修改'}));
    expect(await screen.findByText('旧密码错误')).toBeInTheDocument();
    expect(screen.queryByText(/密码已修改/)).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('console_ops_access_token')).toBe('tok-ops');
  });

  it('强度不足（400 WEAK_PASSWORD）：服务端文案透传，口令未被修改', async () => {
    stubFetchFailure(400, 'WEAK_PASSWORD', '密码强度不足：不能是纯字母');
    render(<ChangePasswordModal open onCancel={onCancel} />);
    await fill('old-pass-phrase', 'abcdefghijk', 'abcdefghijk');
    await userEvent.click(screen.getByRole('button', {name: '确认修改'}));
    expect(await screen.findByText('密码强度不足：不能是纯字母')).toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();
  });
});

function stubFetchFailure(status: number, code: string, detail: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(jsonResponse(status, {status, code, detail}))),
  );
}
