// US-PLT-01 console 半边：operator 登录成功进入布局；非 operator 403 即拒并提示（服务端为准）。

import {render, screen, waitFor} from '@testing-library/react';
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
    mockFetchSequence([
      {status: 200, body: {access_token: 'tok-op'}},
      {status: 200, body: {items: [], total: 0}},
    ]);
    render(<Login onSuccess={onSuccess} />);
    await userEvent.type(screen.getByLabelText('邮箱'), 'op@example.com');
    await userEvent.type(screen.getByLabelText('密码'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', {name: '登 录'}));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem('console_access_token')).toBe('tok-op');
  });

  it('非 operator 403 被拒：提示且不进入、不落令牌', async () => {
    mockFetchSequence([
      {status: 200, body: {access_token: 'tok-user'}},
      {
        status: 403,
        body: {
          type: 'about:blank',
          title: 'Forbidden',
          status: 403,
          code: 'ADMIN_FORBIDDEN',
          detail: '仅平台运营可访问管理端',
          trace_id: 't123',
        },
      },
    ]);
    render(<Login onSuccess={onSuccess} />);
    await userEvent.type(screen.getByLabelText('邮箱'), 'user@example.com');
    await userEvent.type(screen.getByLabelText('密码'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', {name: '登 录'}));
    await waitFor(() => expect(screen.getByText(/仅平台运营可访问管理端/)).toBeInTheDocument());
    expect(onSuccess).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('console_access_token')).toBeNull();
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
