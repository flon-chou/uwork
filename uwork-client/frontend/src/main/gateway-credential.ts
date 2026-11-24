/** 官方网关凭证引导：只存占位串，真实令牌由内核运行时认证状态提供。 */

export const GATEWAY_CREDENTIAL_TYPE = "uwork_gateway_credential";
export const GATEWAY_TOKEN_PLACEHOLDER = "uwork-runtime-gateway-token";

export interface CredentialRow {
  credential_id?: string;
  id?: string;
  type?: string;
  api_key?: string;
}

export interface CredentialRequest {
  (url: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> }>;
}

export function gatewayCredentialId(body: Record<string, unknown>): string | null {
  const rows = Array.isArray(body.credentials) ? body.credentials as CredentialRow[] : [];
  const row = rows.find((item) => item.type === GATEWAY_CREDENTIAL_TYPE);
  const id = row?.credential_id ?? row?.id;
  return typeof id === "string" ? id : null;
}

export function buildCredentialUpsert(cloudOrigin: string): {
  data: { type: string; api_key: string; base_url: string };
} {
  return {
    data: {
      type: GATEWAY_CREDENTIAL_TYPE,
      api_key: GATEWAY_TOKEN_PLACEHOLDER,
      base_url: `${cloudOrigin}/api/v1/model-gateway/v1`,
    },
  };
}

export async function ensureGatewayCredential(
  request: CredentialRequest,
  cloudOrigin: string,
): Promise<string> {
  const listed = await request("/credential/", { method: "GET" });
  if (listed.status !== 200) throw new Error(`网关凭证读取失败（${listed.status}）`);
  const id = gatewayCredentialId(listed.body);
  const payload = buildCredentialUpsert(cloudOrigin);
  if (id === null) {
    const created = await request("/credential/", {
      method: "POST", body: JSON.stringify(payload),
    });
    const credentialId = created.body.credential_id;
    if ((created.status !== 200 && created.status !== 201) || typeof credentialId !== "string") {
      throw new Error(`网关凭证创建失败（${created.status}）`);
    }
    return credentialId;
  }
  const patched = await request(`/credential/${encodeURIComponent(id)}`, {
    method: "PATCH", body: JSON.stringify(payload),
  });
  if (patched.status < 200 || patched.status >= 300) {
    throw new Error(`网关凭证原位替换失败（${patched.status}）`);
  }
  return id;
}
