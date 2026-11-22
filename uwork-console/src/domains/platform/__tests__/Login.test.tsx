// US-PLT-01 console 半边＋整改 F-24：登录只验凭据（operator/企业账号/无归属账号均可进入控制台）；
// 域可见性与锁定在 AdminLayout 探测（§5.1），服务端 403 仍是权限边界。

import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import Login from '../Login';

function mockFetchSequence(responses: {status: number; body: unknown}[]) {
  let index = 0;
  const fetchMock = vi.fn(async () => {
    const response = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return new Response(JSON.stringify(response.body), {
      status: response.status,
      headers: {'Content-Type': 'application/json'},
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('Login', () => {
  const onSuccess = vi.fn();

  beforeEach(() => {
    vi.unstubAllGlobals();
    onSuccess.mockClear();
    window.localStorage.clear();
  });

  it('operator 登录成功后回调进入布局', async () => {
    mockFetchSequence([{status: 200, body: {access_token: 'tok-op'}}]);
    render(<Login onSuccess={onSuccess} />);
    await userEvent.type(screen.getByLabelText('邮箱'), 'op@example.com');
    await userEvent.type(screen.getByLabelText('密码'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', {name: '登 录'}));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem('console_access_token')).toBe('tok-op');
  });

  it('企业账号（非 operator）登录同样放行：域锁定移交 AdminLayout 层（整改 F-24）', async () => {
    mockFetchSequence([{status: 200, body: {access_token: 'tok-user'}}]);
    render(<Login onSuccess={onSuccess} />);
    await userEvent.type(screen.getByLabelText('邮箱'), 'user@example.com');
    await userEvent.type(screen.getByLabelText('密码'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', {name: '登 录'}));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem('console_access_token')).toBe('tok-user');
  });

  it('密码错误 401 不误报为权限问题', async () => {
    mockFetchSequence([
      {
        status: 401,
        body: {status: 401, code: 'AUTH_INVALID_CREDENTIALS', detail: '登录失败统一文案'},
      },
    ]);
    render(<Login onSuccess={onSuccess} />);
    await userEvent.type(screen.getByLabelText('邮箱'), 'user@example.com');
    await userEvent.type(screen.getByLabelText('密码'), 'wrong');
    await userEvent.click(screen.getByRole('button', {name: '登 录'}));
    await waitFor(() => expect(screen.getByText('登录失败统一文案')).toBeInTheDocument());
    expect(onSuccess).not.toHaveBeenCalled();
  });
});
