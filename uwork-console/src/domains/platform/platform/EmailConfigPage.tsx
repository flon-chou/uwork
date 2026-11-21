// 邮件服务配置页（US-PLT-19）：配置摘要（最近保存响应承载——GET 端点未登记）、凭证仅「已配置」、
// 测试发送目标邮箱与结果即时回显。

import {Alert, App, Button, Card, Form, Input, Select, Space} from 'antd';
import {useEffect, useState} from 'react';
import {ApiRequestError, request} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import SecretConfiguredTag from '@/components/SecretConfiguredTag';
import PageHeader from '@/components/PageHeader';

interface EmailConfigSummary {
  configured: boolean;
  version?: number;
  provider_type?: string;
  from_domain?: string;
  from_display?: string;
  updated_by?: string;
  updated_at?: string;
  credential_configured?: boolean;
}

export default function EmailConfigPage() {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const [summary, setSummary] = useState<EmailConfigSummary | null>(null);
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [form] = Form.useForm();

  const [pending, setPending] = useState<Record<string, string> | null>(null);

  // 挂载即取摘要（T12 配置-2：GET 端点已登记；旧版本号用于并发保存冲突判定）
  useEffect(() => {
    (async () => {
      try {
        const result = await request<EmailConfigSummary>('/api/v1/admin/mail-config/summary');
        setSummary(result);
        setLoadedVersion(result.version ?? null);
      } catch {
        // 摘要读取失败不阻塞编辑（保存时以版本冲突显式暴露）
      }
    })();
  }, []);

  const save = async () => {
    if (!pending) {
      return;
    }
    const values = pending;
    const body: Record<string, unknown> = {
      provider_type: values['provider_type'] ?? 'smtp',
      expected_version: loadedVersion ?? undefined,
      connection: {
        host: values['host'] ?? '',
        port: Number(values['port'] ?? 25),
        starttls: values['starttls'] === 'true',
      },
      from_domain: values['from_domain'] ?? '',
      from_display: values['from_display'] || 'UWork',
    };
    if (values['credential']) {
      body['credential'] = values['credential'];
    }
    const result = await request<EmailConfigSummary>('/api/v1/admin/email-config', {
      method: 'PUT',
      body,
    });
    setSummary(result);
    setLoadedVersion(result.version ?? null);
    setPending(null);
    message.success('邮件配置已保存（后续邮件立即按新配置发送）');
  };

  const runTest = async ({to}: {to: string}) => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await request<{ok: boolean; detail: string}>('/api/v1/admin/email-config/test', {
        method: 'POST',
        body: {to},
      });
      setTestResult(`发送成功：${result.detail}`);
    } catch (e) {
      setTestResult(
        `发送失败：${e instanceof ApiRequestError ? e.problem.detail ?? e.problem.code : '未知错误'}（可重试）`,
      );
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
    <PageHeader
      title="邮件服务"
      description="平台级单配置：验证码/邀请/重置/到期提醒/催缴/测试全部经本管道发送（凭据信封加密，永不回显）"
    />
    <Card>
      <Alert
        type="info"
        showIcon
        style={{marginBottom: 16}}
        title="平台级单配置：验证码/邀请/重置/到期提醒/催缴/测试全部经本管道发送。凭证信封加密存储，界面永不回显明文。"
      />
      {summary?.configured && (
        <Space size={24} style={{marginBottom: 16}}>
          <span>服务商：{summary.provider_type}</span>
          <span>发件域名：{summary.from_domain}</span>
          <span>最近变更操作人：{summary.updated_by}</span>
          <span>
            凭证：
            <SecretConfiguredTag
              configured={Boolean(summary.credential_configured)}
              updatedAt={summary.updated_at}
              updatedAtLabel="配置时间"
            />
          </span>
        </Space>
      )}
      <Form form={form} layout="vertical" onFinish={values => setPending(values)}>
        <Space wrap>
          <Form.Item name="provider_type" label="服务商接入形态" initialValue="smtp">
            <Select
              style={{width: 140}}
              options={[
                {value: 'smtp', label: 'SMTP'},
                {value: 'api', label: 'API 形态'},
              ]}
            />
          </Form.Item>
          <Form.Item name="host" label="SMTP 主机" rules={[{required: true}]}>
            <Input placeholder="smtp.example.com" />
          </Form.Item>
          <Form.Item name="port" label="端口" initialValue="25" rules={[{required: true}]}>
            <Input style={{width: 100}} />
          </Form.Item>
          <Form.Item name="starttls" label="STARTTLS" initialValue="false">
            <Select
              style={{width: 100}}
              options={[
                {value: 'false', label: '关闭'},
                {value: 'true', label: '开启'},
              ]}
            />
          </Form.Item>
        </Space>
        <Space wrap>
          <Form.Item name="from_domain" label="发件域名" rules={[{required: true}]}>
            <Input placeholder="mail.uwork.example" />
          </Form.Item>
          <Form.Item name="from_display" label="发件人显示名" initialValue="UWork">
            <Input />
          </Form.Item>
          <Form.Item
            name="credential"
            label={summary?.credential_configured ? '凭证（留空则不变更）' : '凭证（密码/密钥）'}
            rules={summary?.credential_configured ? [] : [{required: true}]}>
            <Input.Password placeholder={summary?.credential_configured ? '已配置——留空保持不变' : ''} />
          </Form.Item>
        </Space>
        <Button type="primary" htmlType="submit">
          保存（二次确认）
        </Button>
      </Form>
      <ConfirmChange
        open={pending !== null}
        title="保存邮件配置"
        diffRows={
          pending
            ? [
                {field: 'provider_type', after: pending['provider_type']},
                {field: 'host', after: pending['host']},
                {field: 'from_domain', after: pending['from_domain']},
                {field: '凭证', after: pending['credential'] ? '更新为新凭证（不回显）' : '不变'},
              ]
            : []
        }
        impact={[
          '配置变更对后续邮件立即生效（在途重试按旧配置完成）',
          '凭证信封加密落库，任何界面与日志不回显明文',
        ]}
        onConfirm={save}
        onCancel={() => setPending(null)}
      />
      <Card size="small" title="发送测试邮件" style={{marginTop: 24}}>
        <Form layout="inline" onFinish={runTest}>
          <Form.Item name="to" label="目标邮箱" rules={[{required: true, type: 'email'}]}>
            <Input style={{width: 260}} />
          </Form.Item>
          <Button htmlType="submit" loading={testing}>
            发送测试邮件
          </Button>
        </Form>
        {testResult && (
          <Alert
            style={{marginTop: 12}}
            type={testResult.startsWith('发送成功') ? 'success' : 'error'}
            showIcon
            title={testResult}
          />
        )}
      </Card>
    </Card>
    </>
  );
}