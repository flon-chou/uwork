import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readCustomModelSecrets,
  writeCustomModelSecrets,
  type Decrypt,
  type Encrypt,
} from "../custom-model-secrets";

const encrypt: Encrypt = async (value) => Buffer.from(value.split("").reverse().join(""));
const decrypt: Decrypt = async (value) => value.toString().split("").reverse().join("");
let root: string | null = null;

function tempRoot(): string {
  root = mkdtempSync(path.join(tmpdir(), "uw-secrets-"));
  return root;
}

afterEach(() => {
  if (root !== null) rmSync(root, { recursive: true, force: true });
  root = null;
});

describe("custom-model-secrets", () => {
  it("缺文件返回空，写入后密文往返一致并过滤空值", async () => {
    const dir = tempRoot();
    await expect(readCustomModelSecrets(dir, "acct", decrypt)).resolves.toEqual({});
    await writeCustomModelSecrets(dir, "acct", { m1: "sk-a", m2: "", m3: "sk-b" }, encrypt);

    const raw = readFileSync(path.join(dir, "custom-model-keys", "acct.enc"), "utf8");
    expect(raw).not.toContain("sk-a");
    await expect(readCustomModelSecrets(dir, "acct", decrypt)).resolves.toEqual({
      m1: "sk-a",
      m3: "sk-b",
    });
  });

  it("密文损坏或解密失败返回空而不抛", async () => {
    const dir = tempRoot();
    await writeCustomModelSecrets(dir, "acct", { m1: "sk-a" }, encrypt);
    await expect(readCustomModelSecrets(dir, "acct", async () => {
      throw new Error("bad");
    })).resolves.toEqual({});
  });

  it("安全存储不可用时既不落密文也不留临时文件", async () => {
    const dir = tempRoot();
    await expect(writeCustomModelSecrets(dir, "acct", { m1: "sk-a" }, async () => {
      throw new Error("unavailable");
    })).rejects.toThrow("unavailable");
    expect(() => readFileSync(path.join(dir, "custom-model-keys", "acct.enc"))).toThrow();
    expect(() => readFileSync(path.join(dir, "custom-model-keys", "acct.enc.tmp"))).toThrow();
  });
});
