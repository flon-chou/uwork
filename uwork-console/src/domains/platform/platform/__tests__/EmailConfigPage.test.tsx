// US-PLT-19 界面：服务商预设、V4 配置预填、不完整态阻断、分级诊断与凭证不回显。

import {render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import EmailConfigPage from '../EmailConfigPage';

const PRESETS = [
  {provider: 'qq', label: 'QQ 邮箱', host: 'smtp.qq.com', port: 465, security_mode: 'ssl'},
  {provider: '163', label: '163 邮箱', host: 'smtp.163.com', port: 465, security_mode: 'ssl'},
  {
    provider: 'outlook',
    label: 'Microsoft 365 / Office 365',
    host: 'smtp.office365.com',
    port: 587,
    security_mode: 'starttls',
  },
  {provider: 'custom', label: '自定义 SMTP', host: null, port: null, security_mode: null},
];

const CONFIGURED_SUMMARY = {
  configured: true,
  version: 4,
  provider_type: 'smtp',
  connection: {
    provider: 'custom',
    host: 'smtp.example.com',
    port: 2525,
    security_mode: 'starttls',
    username: 'smtp-user@example.com',
  },
  from_email: 'notify@mail.uwork.example',
  from_display: 'UWork',
  updated_by: 'op-1',
  updated_at: '2026-11-24T00:00:00Z',
  credential_configured: true,
};

const INCOMPLETE_SUMMARY = {
  ...CONFIGURED_SUMMARY,
  configured: false,
  connection: {
    provider: 'qq',
    host: 'smtp.qq.com',
    port: 465,
    security_mode: 'ssl',
    username: '',
  },
  from_email: '463467022@qq.com',
  missing_fields: ['username'],
  detail: '邮件配置不完整：缺少 username，请重新保存',
};

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

interface MockApiOptions {
  summary?: unknown;
  presets?: unknown[];
  saveResult?: unknown;
  saveStatus?: number;
  saveNetworkError?: Error;
  connectionResult?: unknown;
  sendResult?: unknown;
  sendStatus?: number;
}

function installApi(options: MockApiOptions = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = String(input);
    const method = init?.method ?? 'GET';
    if (target === '/api/v1/admin/email-presets' && method === 'GET') {
      return jsonResponse(200, options.presets ?? PRESETS);
    }
    if (target === '/api/v1/admin/mail-config/summary' && method === 'GET') {
      return jsonResponse(200, options.summary ?? {configured: false});
    }
    if (target === '/api/v1/admin/email-config' && method === 'PUT') {
      if (options.saveNetworkError) {
        throw options.saveNetworkError;
      }
      return jsonResponse(options.saveStatus ?? 200, options.saveResult ?? CONFIGURED_SUMMARY);
    }
    if (target === '/api/v1/admin/email-config/connection-test' && method === 'POST') {
      return jsonResponse(
        200,
        options.connectionResult ?? {
          ok: true,
          stage: 'smtp',
          latency_ms: 42,
          trace_id: 'trace-connection',
          retryable: false,
          detail: '服务商已受理连接请求，不代表收件箱送达',
        },
      );
    }
    if (target === '/api/v1/admin/email-config/test' && method === 'POST') {
      return jsonResponse(
        options.sendStatus ?? 200,
        options.sendResult ?? {
          ok: true,
          detail: '服务商已受理测试邮件，不代表收件箱送达（当前通道：smtp）',
        },
      );
    }
    return jsonResponse(404, {detail: `未模拟的请求：${method} ${target}`});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
}

function callsTo(fetchMock: ReturnType<typeof installApi>, path: string, method: string) {
  return fetchMock.mock.calls.filter(
    ([url, init]) => String(url) === path && (init?.method ?? 'GET') === method,
  );
}

async function waitForLoaded() {
  await waitFor(() =>
    expect(screen.queryByText('正在读取邮件配置与服务商预设…')).not.toBeInTheDocument(),
  );
}

async function chooseProvider(label: string) {
  await userEvent.click(screen.getByRole('combobox', {name: '服务商'}));
  await userEvent.click(await screen.findByTitle(label));
}

async function chooseSecurityMode(label: string) {
  await userEvent.click(screen.getByRole('combobox', {name: '安全模式'}));
  await userEvent.click(await screen.findByTitle(label));
}

async function fillRequiredConnection() {
  await userEvent.type(screen.getByLabelText('SMTP 主机'), 'smtp.example.com');
  await userEvent.type(screen.getByLabelText('端口'), '2525');
  await chooseSecurityMode('STARTTLS（升级 TLS）');
  await userEvent.type(screen.getByLabelText('SMTP 用户名'), 'smtp-user@example.com');
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('EmailConfigPage', () => {
  it('邮件摘要加载时渲染骨架占位，最近变更拆两行并用本地短格式', async () => {
    let resolveSummary!: (response: Response) => void;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const target = String(input);
      if (target === '/api/v1/admin/mail-config/summary') {
        return new Promise<Response>(resolve => {
          resolveSummary = resolve;
        });
      }
      if (target === '/api/v1/admin/email-presets') {
        return jsonResponse(200, PRESETS);
      }
      return jsonResponse(404, {detail: `未模拟的请求：${target}`});
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<EmailConfigPage />);
    // 摘要未返回前先渲染四张占位卡，避免返回后整组下移（O13）
    expect(screen.getByText('当前服务商')).toBeInTheDocument();
    expect(screen.getByText('最近变更')).toBeInTheDocument();

    resolveSummary(jsonResponse(200, CONFIGURED_SUMMARY));
    expect(await screen.findByText('op-1')).toBeInTheDocument();
    // updated_by 与 updated_at 拆成两行；时间为本地短格式 YYYY-MM-DD HH:mm
    expect(screen.getByText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)).toBeInTheDocument();
    expect(screen.getByText('已配置')).toBeInTheDocument();
  });

  it('选择 QQ 预设只回填安全连接，凭证保持空白且不可见', async () => {
    installApi({summary: CONFIGURED_SUMMARY});
    render(<EmailConfigPage />);
    await waitForLoaded();

    await chooseProvider('QQ 邮箱');

    expect(screen.getByLabelText('SMTP 主机')).toHaveValue('smtp.qq.com');
    expect(screen.getByLabelText('端口')).toHaveValue('465');
    expect(screen.getByRole('combobox', {name: '安全模式'}).closest('.ant-select')).toHaveTextContent(
      'SSL（隐式 TLS）',
    );
    expect(screen.getByLabelText('SMTP 用户名')).toHaveValue('smtp-user@example.com');
    expect(screen.getByLabelText('发件邮箱')).toHaveValue('notify@mail.uwork.example');
    expect(screen.getByLabelText('凭证（留空则不变更）')).toHaveValue('');
    expect(screen.getByLabelText('凭证（留空则不变更）')).toHaveAttribute('type', 'password');
  });

  it('按后端预设回填 163 与 Microsoft 365，自定义预设不猜默认值', async () => {
    installApi();
    render(<EmailConfigPage />);
    await waitForLoaded();

    await chooseProvider('163 邮箱');
    expect(screen.getByLabelText('SMTP 主机')).toHaveValue('smtp.163.com');
    expect(screen.getByLabelText('端口')).toHaveValue('465');

    await chooseProvider('Microsoft 365 / Office 365');
    expect(screen.getByLabelText('SMTP 主机')).toHaveValue('smtp.office365.com');
    expect(screen.getByLabelText('端口')).toHaveValue('587');
    expect(screen.getByRole('combobox', {name: '安全模式'}).closest('.ant-select')).toHaveTextContent(
      'STARTTLS（升级 TLS）',
    );

    await chooseProvider('自定义 SMTP');
    expect(screen.getByLabelText('SMTP 主机')).toHaveValue('');
    expect(screen.getByLabelText('端口')).toHaveDisplayValue('');
    expect(screen.getByRole('combobox', {name: '安全模式'}).closest('.ant-select')).toHaveTextContent(
      '请选择安全模式',
    );
    expect(screen.queryByText('API 形态')).not.toBeInTheDocument();
  });

  it('完整摘要预填 V4 字段，由摘要、四张设置卡片与保存条组成', async () => {
    installApi({summary: CONFIGURED_SUMMARY});
    const {container} = render(<EmailConfigPage />);
    await waitForLoaded();
    await waitFor(() => expect(screen.getByLabelText('端口')).toHaveValue('2525'));

    expect(screen.getByLabelText('SMTP 主机')).toHaveValue('smtp.example.com');
    expect(screen.getByLabelText('端口')).toHaveValue('2525');
    expect(screen.getByRole('combobox', {name: '安全模式'}).closest('.ant-select')).toHaveTextContent(
      'STARTTLS（升级 TLS）',
    );
    expect(screen.getByLabelText('SMTP 用户名')).toHaveValue('smtp-user@example.com');
    expect(screen.getByLabelText('发件邮箱')).toHaveValue('notify@mail.uwork.example');
    expect(screen.getByLabelText('发件人显示名')).toHaveValue('UWork');
    expect(screen.getByLabelText('凭证（留空则不变更）')).toHaveValue('');
    expect(screen.getByText('已配置')).toBeInTheDocument();
    expect(screen.getByText('当前服务商')).toBeInTheDocument();
    expect(screen.getAllByText('发件邮箱').length).toBeGreaterThan(0);
    expect(screen.getByText('凭证状态')).toBeInTheDocument();
    expect(screen.getByText('最近变更')).toBeInTheDocument();
    expect(screen.queryByRole('heading', {level: 1})).toBeNull();
    expect(screen.getByRole('heading', {name: '服务商与连接', level: 3})).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: '发件身份', level: 3})).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: '凭证', level: 3})).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: '诊断', level: 3})).toBeInTheDocument();
    expect(screen.getByText('所有更改已保存')).toBeInTheDocument();
    expect(container.querySelector('form form')).toBeNull();
  });

  it('字段改动启用保存与重置，重置恢复最近加载值并清空凭证输入', async () => {
    installApi({summary: CONFIGURED_SUMMARY});
    render(<EmailConfigPage />);
    await waitForLoaded();
    const displayName = screen.getByLabelText('发件人显示名');
    const credential = screen.getByLabelText('凭证（留空则不变更）');

    await userEvent.clear(displayName);
    await userEvent.type(displayName, '新的发件人');
    await userEvent.type(credential, 'secret-token-abc');

    expect(screen.getByText('有未保存的更改')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '保存'})).toBeEnabled();
    await userEvent.click(screen.getByRole('button', {name: '重置'}));
    expect(displayName).toHaveValue('UWork');
    expect(credential).toHaveValue('');
    expect(screen.getByText('所有更改已保存')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();
  });

  it('连接测试动作不触发保存条改动状态', async () => {
    installApi({summary: CONFIGURED_SUMMARY});
    render(<EmailConfigPage />);
    await waitForLoaded();

    await userEvent.click(screen.getByRole('button', {name: '测试连接'}));

    expect(
      await screen.findByText('连接测试需重新填写凭证；留空沿用仅适用于保存配置'),
    ).toBeInTheDocument();
    expect(screen.getByText('所有更改已保存')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();
  });

  it('不完整旧配置展示 missing_fields、保留可修复预填并阻止测试发送', async () => {
    const fetchMock = installApi({summary: INCOMPLETE_SUMMARY});
    render(<EmailConfigPage />);
    await waitForLoaded();

    expect(screen.getByText(/缺少字段：username/)).toBeInTheDocument();
    expect(screen.getByLabelText('SMTP 主机')).toHaveValue('smtp.qq.com');
    expect(screen.getByLabelText('端口')).toHaveValue('465');
    expect(screen.getByLabelText('发件邮箱')).toHaveValue('463467022@qq.com');
    expect(screen.getByLabelText('SMTP 用户名')).toHaveValue('');
    const sendButton = screen.getByRole('button', {name: '发送测试邮件'});
    expect(sendButton).toBeDisabled();
    expect(screen.getByRole('button', {name: '测试连接'})).toBeEnabled();

    await userEvent.type(screen.getByLabelText('目标邮箱'), 'ops@example.com');
    await userEvent.click(sendButton);
    expect(callsTo(fetchMock, '/api/v1/admin/email-config/test', 'POST')).toHaveLength(0);
  });

  it('保存使用完整发件邮箱与安全模式，确认不展示凭证且保存后清空输入', async () => {
    const fetchMock = installApi({
      summary: CONFIGURED_SUMMARY,
      saveResult: {
        ...CONFIGURED_SUMMARY,
        version: 5,
        connection: {
          provider: 'qq',
          host: 'smtp.qq.com',
          port: 465,
          security_mode: 'ssl',
          username: '463467022@qq.com',
        },
        from_email: '463467022@qq.com',
      },
    });
    const {container} = render(<EmailConfigPage />);
    await waitForLoaded();
    await chooseProvider('QQ 邮箱');
    await userEvent.clear(screen.getByLabelText('SMTP 用户名'));
    await userEvent.type(screen.getByLabelText('SMTP 用户名'), '463467022@qq.com');
    await userEvent.clear(screen.getByLabelText('发件邮箱'));
    await userEvent.type(screen.getByLabelText('发件邮箱'), '463467022@qq.com');
    await userEvent.type(screen.getByLabelText('凭证（留空则不变更）'), 'secret-token-abc');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    const confirmButton = await screen.findByRole('button', {name: '确认执行'});
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByText('secret-token-abc')).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent('更新为新凭证（不回显）');
    await userEvent.click(confirmButton);

    await waitFor(() => expect(screen.getByLabelText('凭证（留空则不变更）')).toHaveValue(''));
    const putCalls = callsTo(fetchMock, '/api/v1/admin/email-config', 'PUT');
    expect(putCalls).toHaveLength(1);
    const body = requestBody(putCalls[0][1]);
    expect(body).toMatchObject({
      provider_type: 'smtp',
      expected_version: 4,
      connection: {
        provider: 'qq',
        host: 'smtp.qq.com',
        port: 465,
        security_mode: 'ssl',
        username: '463467022@qq.com',
      },
      from_email: '463467022@qq.com',
      from_display: 'UWork',
      credential: 'secret-token-abc',
    });
    expect(body).not.toHaveProperty('from_domain');
    expect(body['connection']).not.toHaveProperty('starttls');
    expect(container.textContent).not.toContain('secret-token-abc');
  });

  it('保存网络失败只显示脱敏提示，不暴露异常原文并保留重试状态', async () => {
    const rawError = 'TypeError: fetch failed secret-token-abc at smtp.example.com:2525';
    const fetchMock = installApi({
      summary: CONFIGURED_SUMMARY,
      saveNetworkError: new TypeError(rawError),
    });
    const {baseElement} = render(<EmailConfigPage />);
    await waitForLoaded();
    await userEvent.type(screen.getByLabelText('凭证（留空则不变更）'), 'secret-token-abc');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));

    expect(
      await screen.findByText('邮件配置保存失败，请检查填写内容后重试', {}, {timeout: 5000}),
    ).toBeInTheDocument();
    const confirmButton = screen.getByRole('button', {name: '确认执行'});
    await waitFor(() => expect(confirmButton).toBeEnabled(), {timeout: 5000});
    expect(callsTo(fetchMock, '/api/v1/admin/email-config', 'PUT')).toHaveLength(1);
    expect(baseElement.textContent).not.toContain(rawError);
    expect(baseElement.textContent).not.toContain('secret-token-abc');
    expect(screen.getByLabelText('凭证（留空则不变更）')).toHaveValue('secret-token-abc');
  });

  it('保存 5xx 失败只显示固定提示，不展示服务端异常标题与原文', async () => {
    const rawDetail = 'java.lang.IllegalStateException: secret-token-abc at MailSender.send';
    installApi({
      summary: CONFIGURED_SUMMARY,
      saveStatus: 502,
      saveResult: {
        type: 'about:blank',
        title: 'Internal Server Error',
        status: 502,
        code: 'EMAIL_SEND_FAILED',
        detail: rawDetail,
        trace_id: 'trace-save-502',
      },
    });
    const {baseElement} = render(<EmailConfigPage />);
    await waitForLoaded();
    await userEvent.type(screen.getByLabelText('凭证（留空则不变更）'), 'secret-token-abc');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));

    const confirmButton = await screen.findByRole('button', {name: '确认执行'}, {timeout: 5000});
    await waitFor(() => expect(confirmButton).not.toHaveClass('ant-btn-loading'));
    expect(baseElement.textContent).not.toContain(rawDetail);
    expect(baseElement.textContent).not.toContain('Internal Server Error');
    expect(baseElement.textContent).not.toContain('secret-token-abc');
    expect(
      await screen.findByText('邮件配置保存失败，请检查填写内容后重试'),
    ).toBeInTheDocument();
    expect(confirmButton).toBeEnabled();
  });

  it('发件邮箱只填域名时在保存前提示且不发起保存', async () => {
    const fetchMock = installApi();
    render(<EmailConfigPage />);
    await waitForLoaded();
    await fillRequiredConnection();
    await userEvent.type(screen.getByLabelText('发件邮箱'), 'qq.com');
    await userEvent.type(screen.getByLabelText('凭证（密码/密钥）'), 'secret-token-abc');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('请输入完整发件邮箱（如 name@qq.com）')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: '确认执行'})).not.toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/v1/admin/email-config', 'PUT')).toHaveLength(0);
  });

  it('连接测试与测试邮件分离，诊断展示阶段、耗时、trace_id 与可重试性', async () => {
    const fetchMock = installApi({
      summary: CONFIGURED_SUMMARY,
      connectionResult: {
        ok: false,
        stage: 'auth',
        latency_ms: 123,
        trace_id: 'trace-connection-1',
        retryable: false,
        detail: '认证失败，请检查用户名、凭证及服务商 SMTP 认证设置',
      },
    });
    const {container} = render(<EmailConfigPage />);
    await waitForLoaded();
    await userEvent.type(screen.getByLabelText('凭证（留空则不变更）'), 'secret-token-abc');
    await userEvent.click(screen.getByRole('button', {name: '测试连接'}));

    expect(await screen.findByText('trace-connection-1')).toBeInTheDocument();
    expect(screen.getByText(/auth（认证）/)).toBeInTheDocument();
    expect(screen.getByText('123 ms')).toBeInTheDocument();
    expect(screen.getByText('否')).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/v1/admin/email-config/connection-test', 'POST')).toHaveLength(1);
    expect(callsTo(fetchMock, '/api/v1/admin/email-config/test', 'POST')).toHaveLength(0);
    const connectionBody = requestBody(
      callsTo(fetchMock, '/api/v1/admin/email-config/connection-test', 'POST')[0][1],
    );
    expect(connectionBody).toMatchObject({
      connection: {
        provider: 'custom',
        host: 'smtp.example.com',
        port: 2525,
        security_mode: 'starttls',
        username: 'smtp-user@example.com',
      },
      credential: 'secret-token-abc',
    });
    expect(container.textContent).not.toContain('secret-token-abc');

    await userEvent.type(screen.getByLabelText('目标邮箱'), 'ops@example.com');
    await userEvent.click(screen.getByRole('button', {name: '发送测试邮件'}));
    expect(await screen.findByText('服务商已受理测试邮件')).toBeInTheDocument();
    expect(
      screen.getByText('服务商已受理测试邮件，不代表收件箱送达（当前通道：smtp）'),
    ).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/v1/admin/email-config/test', 'POST')).toHaveLength(1);
    expect(
      requestBody(callsTo(fetchMock, '/api/v1/admin/email-config/test', 'POST')[0][1]),
    ).toEqual({to: 'ops@example.com'});
  });

  it('测试邮件失败展示脱敏详情、stage、retryable 与 trace_id', async () => {
    installApi({
      summary: CONFIGURED_SUMMARY,
      sendStatus: 502,
      sendResult: {
        type: 'about:blank',
        title: 'Bad Gateway',
        status: 502,
        code: 'EMAIL_SEND_FAILED',
        detail: 'TCP 连接失败或超时，请检查端口与网络连通性',
        trace_id: 'trace-send-1',
        stage: 'tcp',
        retryable: true,
      },
    });
    const {container} = render(<EmailConfigPage />);
    await waitForLoaded();
    await userEvent.type(screen.getByLabelText('目标邮箱'), 'ops@example.com');
    await userEvent.click(screen.getByRole('button', {name: '发送测试邮件'}));

    const failureTitle = await screen.findByText('测试邮件发送失败');
    const failureAlert = failureTitle.closest('.ant-alert');
    expect(failureAlert).not.toBeNull();
    const alert = within(failureAlert as HTMLElement);
    expect(alert.getByText('TCP 连接失败或超时，请检查端口与网络连通性')).toBeInTheDocument();
    expect(alert.getByText(/tcp（TCP 连接）/)).toBeInTheDocument();
    expect(alert.getByText('可重试')).toBeInTheDocument();
    expect(alert.getByText('是')).toBeInTheDocument();
    expect(alert.getByText('trace-send-1')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/at .*\.java|Exception:|secret-token/);
  });

  it.each([
    {provider: 'QQ 邮箱', securityMode: 'SSL（隐式 TLS）'},
    {provider: 'Microsoft 365 / Office 365', securityMode: 'STARTTLS（升级 TLS）'},
  ])('$provider 预设禁用 none 明文模式', async ({provider, securityMode}) => {
    installApi({summary: CONFIGURED_SUMMARY});
    render(<EmailConfigPage />);
    await waitForLoaded();

    await chooseProvider(provider);
    await userEvent.click(screen.getByRole('combobox', {name: '安全模式'}));
    const noneOption = await screen.findByTitle('none（明文传输）');
    expect(noneOption).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(noneOption);

    expect(screen.getByRole('combobox', {name: '安全模式'}).closest('.ant-select')).toHaveTextContent(
      securityMode,
    );
    expect(
      screen.queryByRole('checkbox', {name: '我了解 none 会通过明文网络传输 SMTP 凭证'}),
    ).not.toBeInTheDocument();
  });

  it('none 连接测试在显式接受明文风险前不发起请求', async () => {
    const fetchMock = installApi({summary: CONFIGURED_SUMMARY});
    render(<EmailConfigPage />);
    await waitForLoaded();
    await chooseSecurityMode('none（明文传输）');
    await userEvent.type(screen.getByLabelText('凭证（留空则不变更）'), 'secret-token-abc');
    const connectionButton = screen.getByRole('button', {name: '测试连接'});

    await userEvent.click(connectionButton);
    expect(await screen.findByText('请确认了解明文传输风险')).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/v1/admin/email-config/connection-test', 'POST')).toHaveLength(0);

    await userEvent.click(
      screen.getByRole('checkbox', {name: '我了解 none 会通过明文网络传输 SMTP 凭证'}),
    );
    await userEvent.click(connectionButton);
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/admin/email-config/connection-test', 'POST')).toHaveLength(1),
    );
    const body = requestBody(
      callsTo(fetchMock, '/api/v1/admin/email-config/connection-test', 'POST')[0][1],
    );
    expect(body).toMatchObject({
      connection: {security_mode: 'none'},
      credential: 'secret-token-abc',
    });
    expect(await screen.findByText('trace-connection')).toBeInTheDocument();
  });

  it('none 明文模式仅允许自定义且须显式确认风险后才能保存', async () => {
    const fetchMock = installApi();
    render(<EmailConfigPage />);
    await waitForLoaded();
    await fillRequiredConnection();
    await userEvent.type(screen.getByLabelText('发件邮箱'), 'notify@example.com');
    await userEvent.type(screen.getByLabelText('凭证（密码/密钥）'), 'secret-token-abc');
    await chooseSecurityMode('none（明文传输）');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('请确认了解明文传输风险')).toBeInTheDocument();
    expect(callsTo(fetchMock, '/api/v1/admin/email-config', 'PUT')).toHaveLength(0);
    await userEvent.click(
      screen.getByRole('checkbox', {name: '我了解 none 会通过明文网络传输 SMTP 凭证'}),
    );
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    expect(await screen.findByRole('button', {name: '确认执行'})).toBeInTheDocument();
  });
});
