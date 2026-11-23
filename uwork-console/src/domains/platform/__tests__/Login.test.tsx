// 入口登录页（US-PLT-01 console 半边；console-ui.md §2/§7.2 双入口）：企业入口与运营入口各自调对应登录
// 端点、令牌分储互不串用；非 operator 登运营入口的 403 与密码错误的 401 原样呈现服务端文案。
// 入口域门控与令牌域隔离在 AdminLayout/App 层（见 routing.test.tsx），服务端鉴权仍是权限边界。

import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import Login from '../Login';

function mockFetchSequence(responses: {status: number; body: unknown}[]) {
  let index = 0;
  const fetchMock = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) => {
    const response = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return Promise.resolve(
      new Response(JSON.stringify(response.body), {
        status: response.status,
        headers: {'Content-Type': 'application/json'},
      }),
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** 最后一次登录请求的 URL 与请求体。 */
function lastLoginRequest(fetchMock: ReturnType<typeof mockFetchSequence>) {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as unknown as [
    string,
    RequestInit,
  ];
  return {url: String(url), body: JSON.parse(String(init.body)) as unknown};
}

async function submitForm() {
  await userEvent.type(screen.getByLabelText('邮箱'), 'someone@example.com');
  await userEvent.type(screen.getByLabelText('密码'), 'secret-pass');
  await userEvent.click(screen.getByRole('button', {name: '登 录'}));
}

describe('Login', () => {
  const onSuccess = vi.fn();

  beforeEach(() => {
    vi.unstubAllGlobals();
    onSuccess.mockClear();
    window.localStorage.clear();
  });

  it('企业入口：调公共登录端点，令牌落企业域（运营域不写）', async () => {
    const fetchMock = mockFetchSequence([{status: 200, body: {access_token: 'tok-user'}}]);
    render(<Login variant="enterprise" onSuccess={onSuccess} />);
    expect(screen.getByText('UWork 企业管理')).toBeInTheDocument();
    await submitForm();
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(lastLoginRequest(fetchMock).url).toBe('/api/v1/auth/login/email');
    expect(lastLoginRequest(fetchMock).body).toEqual({email: 'someone@example.com', password: 'secret-pass'});
    expect(window.localStorage.getItem('console_access_token')).toBe('tok-user');
    expect(window.localStorage.getItem('console_ops_access_token')).toBeNull();
  });

  it('运营入口：调运营登录端点，令牌落运营域（企业域不写）', async () => {
    const fetchMock = mockFetchSequence([{status: 200, body: {access_token: 'tok-ops'}}]);
    render(<Login variant="ops" onSuccess={onSuccess} />);
    expect(screen.getByText('UWork 平台运营')).toBeInTheDocument();
    await submitForm();
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(lastLoginRequest(fetchMock).url).toBe('/api/v1/admin/auth/login');
    expect(lastLoginRequest(fetchMock).body).toEqual({email: 'someone@example.com', password: 'secret-pass'});
    expect(window.localStorage.getItem('console_ops_access_token')).toBe('tok-ops');
    expect(window.localStorage.getItem('console_access_token')).toBeNull();
  });

  it('运营入口：非 operator 的 403 原样呈现服务端文案，不写令牌', async () => {
    mockFetchSequence([
      {status: 403, body: {status: 403, code: 'ADMIN_FORBIDDEN', detail: '仅平台运营可登录运营入口'}},
    ]);
    render(<Login variant="ops" onSuccess={onSuccess} />);
    await submitForm();
    await waitFor(() => expect(screen.getByText('仅平台运营可登录运营入口')).toBeInTheDocument());
    expect(onSuccess).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('console_ops_access_token')).toBeNull();
  });

  it('密码错误 401 不误报为权限问题', async () => {
    mockFetchSequence([
      {
        status: 401,
        body: {status: 401, code: 'AUTH_INVALID_CREDENTIALS', detail: '登录失败统一文案'},
      },
    ]);
    render(<Login variant="enterprise" onSuccess={onSuccess} />);
    await submitForm();
    await waitFor(() => expect(screen.getByText('登录失败统一文案')).toBeInTheDocument());
    expect(onSuccess).not.toHaveBeenCalled();
  });
});
