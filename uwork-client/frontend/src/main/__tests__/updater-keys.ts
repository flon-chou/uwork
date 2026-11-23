/**
 * 更新验签测试密钥（仅测试工具；§11.3 签名形态 2026-11-23 复审轮 M-1）：
 * 与 src/main/updater.ts 内置 PLATFORM_PUBLIC_KEY 成对的 Ed25519 测试私钥
 * （PKCS8 DER 的 base64）。私钥只存在于本测试工具——生产私钥平台侧保管，
 * 客户端代码零私钥持有。Fake 更新源用本私钥对 feed 规范化串签名。
 */

import { createPrivateKey, sign as edSign } from "node:crypto";
import { canonicalFeedString } from "../updater";

/** 测试私钥（与 PLATFORM_PUBLIC_KEY 成对的测试密钥对；勿用于生产）。 */
export const TEST_PLATFORM_PRIVATE_KEY =
  "MC4CAQAwBQYDK2VwBCIEIHJjoV3EIc8gf1nyf3hZWB3n0XKCBoWVBwYNCZU4Pj2L";

/** 用测试私钥对 feed 规范化串签名（Fake 更新源侧）。 */
export function signFeed(entry: {
  version: string;
  channel: string;
  notes: string;
  url: string;
  sha256: string;
}): string {
  const key = createPrivateKey({
    key: Buffer.from(TEST_PLATFORM_PRIVATE_KEY, "base64"),
    format: "der",
    type: "pkcs8",
  });
  return edSign(null, Buffer.from(canonicalFeedString(entry), "utf8"), key).toString("base64");
}
