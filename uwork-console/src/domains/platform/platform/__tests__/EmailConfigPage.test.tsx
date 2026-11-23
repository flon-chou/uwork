// US-PLT-19 界面：摘要/凭证不回显/测试发送回显。

import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import EmailConfigPage from '../EmailConfigPage';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('EmailConfigPage', () => {
  it('保存后展示摘要；凭证仅「已配置」，任何渲染路径无明文', async () => {
    const summaryResponse = () =>
      jsonResponse(200, {
        configured: true,
        version: 2,
        provider_type: 'smtp',
        connection: {host: 'smtp.example.com', port: 25, starttls: false, username: 'smtp-user@example.com'},
        from_domain: 'mail.uwork.example',
        from_display: 'UWork',
        updated_by: 'op-1',
        updated_at: '2026-11-20T00:00:00Z',
        credential_configured: true,
      });
    const fetchMock = vi.fn(async (url: unknown) => {
      const target = String(url);
      if (target.endsWith('/api/v1/admin/mail-config/summary')) {
        return summaryResponse(); // 挂载 GET 摘要（§7.13 登记路径；T13 接棒修正请求目标）
      }
      if (target.includes('/api/v1/admin/email-config') && target.endsWith('email-config')) {
        // PUT 保存成功：返回摘要体本身（此前误包 Response 序列化为 {}，摘要被清空——拆除期外真实缺陷）
        return jsonResponse(200, {
          configured: true,
          version: 2,
          provider_type: 'smtp',
          connection: {host: 'smtp.example.com', port: 25, starttls: false, username: 'smtp-user@example.com'},
          from_domain: 'mail.uwork.example',
          from_display: 'UWork',
          updated_by: 'op-1',
          updated_at: '2026-11-20T00:00:00Z',
          credential_configured: true,
        });
      }
      return summaryResponse();
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = render(<EmailConfigPage />);
    await userEvent.clear(screen.getByLabelText('SMTP 主机'));
    await userEvent.type(screen.getByLabelText('SMTP 主机'), 'smtp.example.com');
    await userEvent.clear(screen.getByLabelText('发件域名'));
    await userEvent.type(screen.getByLabelText('发件域名'), 'mail.uwork.example');
    await userEvent.type(await screen.findByLabelText(/凭证（留空则不变更）/), 'secret-token-abc');
    await userEvent.click(screen.getByRole('button', {name: /保存（二次确认）/}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(container.textContent).toContain('发件域名：mail.uwork.example'));
    expect(screen.getByText('最近变更操作人：op-1')).toBeInTheDocument();
    expect(screen.getByText('已配置')).toBeInTheDocument();
    // 红线：输入过的凭证明文不残留在已保存摘要中
    expect(container.textContent).not.toContain('secret-token-abc');
    // PUT 请求体含凭证（唯一明文通路）＋expected_version（并发冲突判定），摘要与页面状态无明文
    const putCall = fetchMock.mock.calls
      .map((c) => c as unknown as [string, RequestInit])
      .find(([url, init]) => url === '/api/v1/admin/email-config' && init.method === 'PUT');
    expect(putCall).toBeDefined();
    expect(String(putCall![1].body)).toContain('smtp.example.com');
    expect(String(putCall![1].body)).toContain('smtp-user@example.com');
    expect(String(putCall![1].body)).toContain('expected_version');
  });

  it('摘要中的非密钥配置预填，凭证保持空白', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(200, {
        configured: true,
        version: 3,
        provider_type: 'smtp',
        connection: {host: 'smtp.qq.com', port: 587, starttls: true, username: '463467022@qq.com'},
        from_domain: 'qq.com',
        from_display: 'UWork',
        updated_by: 'ops000000001',
        updated_at: '2026-11-24T00:00:00Z',
        credential_configured: true,
      })),
    );
    render(<EmailConfigPage />);

    await waitFor(() => expect(screen.getByLabelText('SMTP 主机')).toHaveValue('smtp.qq.com'));
    expect(screen.getByLabelText('端口')).toHaveValue('587');
    expect(screen.getByLabelText('SMTP 用户名')).toHaveValue('463467022@qq.com');
    expect(screen.getByLabelText('发件域名')).toHaveValue('qq.com');
    expect(screen.getByLabelText('发件人显示名')).toHaveValue('UWork');
    expect(screen.getByLabelText(/凭证（留空则不变更）/)).toHaveValue('');
  });

  it('发件域名填完整邮箱时在保存前提示且不发起保存', async () => {
    const fetchMock = vi.fn(async (url: unknown, _init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/api/v1/admin/mail-config/summary')) {
        return jsonResponse(200, {configured: false});
      }
      return jsonResponse(200, {configured: true});
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<EmailConfigPage />);

    await userEvent.type(screen.getByLabelText('SMTP 主机'), 'smtp.qq.com');
    await userEvent.type(screen.getByLabelText('发件域名'), '463467022@qq.com');
    await userEvent.type(screen.getByLabelText('凭证（密码/密钥）'), 'secret-token-abc');
    await userEvent.click(screen.getByRole('button', {name: /保存（二次确认）/}));

    expect(await screen.findByText(/发件域名不能包含@/)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: '确认执行'})).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url, init]) =>
      String(url) === '/api/v1/admin/email-config' && init?.method === 'PUT')).toHaveLength(0);
  });

  it('测试发送结果即时回显（成功与失败两态）', async () => {
    let call = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const target = String(url);
        if (target.endsWith('/api/v1/admin/mail-config/summary')) {
          return jsonResponse(200, {configured: false}); // 挂载 GET 摘要（未配置形态；§7.13 登记路径）
        }
        call += 1;
        if (call === 1) {
          return jsonResponse(200, {ok: true, detail: '测试邮件已投递（当前通道：dev 日志投递器兜底）'});
        }
        return jsonResponse(502, {status: 502, code: 'EMAIL_SEND_FAILED', detail: '连接超时（可重试）'});
      }),
    );
    render(<EmailConfigPage />);
    await userEvent.type(screen.getByLabelText('目标邮箱'), 'ops@example.com');
    await userEvent.click(screen.getByRole('button', {name: '发送测试邮件'}));
    await waitFor(() => expect(screen.getByText(/dev 日志投递器兜底/)).toBeInTheDocument());
    // 失败态
    await userEvent.click(screen.getByRole('button', {name: '发送测试邮件'}));
    await waitFor(() => expect(screen.getByText(/连接超时/)).toBeInTheDocument());
    expect(screen.getByText(/可重试/)).toBeInTheDocument();
  });
});
