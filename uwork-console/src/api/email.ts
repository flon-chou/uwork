// 邮件配置面 API（软件设计 §7.13）：预设、版本化配置、连接诊断与测试发送均直连云端真源。

import {request} from './http';

export type EmailProvider = 'qq' | '163' | 'outlook' | 'custom';
export type EmailSecurityMode = 'starttls' | 'ssl' | 'none';
export type MailTestStage = 'dns' | 'tcp' | 'tls' | 'auth' | 'smtp' | 'config';

export interface EmailConnection {
  provider: EmailProvider;
  host: string;
  port: number;
  security_mode: EmailSecurityMode;
  username: string;
}

export interface EmailPreset {
  provider: EmailProvider;
  label: string;
  host: string | null;
  port: number | null;
  security_mode: EmailSecurityMode | null;
}

export interface EmailConfigSummary {
  configured: boolean;
  version?: number;
  provider_type?: 'smtp';
  connection?: EmailConnection;
  from_email?: string;
  from_display?: string;
  updated_by?: string;
  updated_at?: string | null;
  credential_configured?: boolean;
  missing_fields?: string[];
  detail?: string;
}

export interface EmailConfigBody {
  provider_type: 'smtp';
  expected_version?: number;
  connection: EmailConnection;
  from_email: string;
  from_display: string;
  /** 留空或省略表示沿用既有密文；界面永不回显。 */
  credential?: string;
}

export interface MailTestResult {
  ok: boolean;
  stage: MailTestStage;
  latency_ms: number;
  trace_id: string;
  retryable: boolean;
  detail: string;
}

export interface EmailTestResult {
  ok: boolean;
  detail: string;
}

export const listEmailPresets = () => request<EmailPreset[]>('/api/v1/admin/email-presets');

export const getEmailConfigSummary = () =>
  request<EmailConfigSummary>('/api/v1/admin/mail-config/summary');

export const saveEmailConfig = (body: EmailConfigBody) =>
  request<EmailConfigSummary>('/api/v1/admin/email-config', {method: 'PUT', body});

export const testEmailConnection = (body: {connection: EmailConnection; credential: string}) =>
  request<MailTestResult>('/api/v1/admin/email-config/connection-test', {
    method: 'POST',
    body,
  });

export const sendTestEmail = (to: string) =>
  request<EmailTestResult>('/api/v1/admin/email-config/test', {method: 'POST', body: {to}});
