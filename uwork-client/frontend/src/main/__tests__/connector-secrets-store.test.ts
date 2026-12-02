import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  mergeSecretStatus,
  readConnectorSecrets,
  writeConnectorSecrets,
  type ConnectorDeclaration,
  type Decrypt,
  type Encrypt,
} from "../connector-secrets-store";

// C2 主进程凭证存储（§3.10 D12）：密文落盘、零明文、account+device+key_ref 隔离、三态合并。
const encrypt: Encrypt = async (value) => Buffer.from(value.split("").reverse().join(""));
const decrypt: Decrypt = async (value) => value.toString().split("").reverse().join("");
let root: string | null = null;

function tempRoot(): string {
  root = mkdtempSync(path.join(tmpdir(), "uw-connector-secrets-"));
  return root;
}

afterEach(() => {
  if (root !== null) rmSync(root, { recursive: true, force: true });
  root = null;
});

describe("connector-secrets-store", () => {
  it("缺文件＝空表（未授权）；写入后密文往返一致且不含明文", async () => {
    const dir = tempRoot();
    await expect(readConnectorSecrets(dir, "acct", decrypt)).resolves.toEqual({
      entries: {},
      unreadable: false,
    });
    await writeConnectorSecrets(dir, "acct", "device-1", {
      "uwork:connector:cn1:API_KEY": { value: "sk-live-abc", updated_at: "2026-12-02T10:00:00Z" },
      "uwork:connector:cn1:EMPTY": { value: "", updated_at: "2026-12-02T10:00:00Z" },
    }, encrypt);

    const raw = readFileSync(path.join(dir, "connector-secrets", "acct.enc"), "utf8");
    expect(raw).not.toContain("sk-live-abc");
    const read = await readConnectorSecrets(dir, "acct", decrypt);
    expect(read.unreadable).toBe(false);
    expect(Object.keys(read.entries)).toEqual(["uwork:connector:cn1:API_KEY"]);
    expect(read.entries["uwork:connector:cn1:API_KEY"].value).toBe("sk-live-abc");
  });

  it("密文损坏＝unreadable（三态 invalid）且不抛", async () => {
    const dir = tempRoot();
    await writeConnectorSecrets(dir, "acct", "device-1", {
      "uwork:connector:cn1:API_KEY": { value: "sk-live-abc", updated_at: "" },
    }, encrypt);
    const read = await readConnectorSecrets(dir, "acct", async () => {
      throw new Error("bad");
    });
    expect(read.unreadable).toBe(true);
    expect(read.entries).toEqual({});
  });

  it("声明×存储合并三态：configured/missing/invalid（零回显）", () => {
    const declarations: ConnectorDeclaration[] = [{
      capability_id: "cn1",
      mcp_type: "http",
      injectable: true,
      keys: [
        { key: "API_KEY", name: "X-API-Key", key_ref: "uwork:connector:cn1:API_KEY", target: "header" },
        { key: "AUTH_TOKEN", name: "Authorization", key_ref: "uwork:connector:cn1:AUTH_TOKEN", target: "header" },
      ],
    }];
    const configured = mergeSecretStatus(declarations, {
      entries: {
        "uwork:connector:cn1:API_KEY": { value: "secret", updated_at: "2026-12-02T10:00:00Z" },
      },
      unreadable: false,
    });
    expect(configured[0].keys.map(key => key.status)).toEqual(["configured", "missing"]);
    expect(configured[0].keys[0].updated_at).toBe("2026-12-02T10:00:00Z");
    expect(JSON.stringify(configured)).not.toContain("secret");

    const invalid = mergeSecretStatus(declarations, { entries: {}, unreadable: true });
    expect(invalid[0].keys.map(key => key.status)).toEqual(["invalid", "invalid"]);
  });
});