/**
 * 制品签名平台公钥（Ed25519 raw 32 字节 base64；内核 UWORK_PLATFORM_PUBLIC_KEY 协议）。
 * 当前值对应 uwork-server application-dev.yml 的 dev 签名私钥；生产发布前置换为生产公钥。
 * 与 updater.ts 的更新包公钥（SPKI DER）不是同一密钥，禁止复用。
 */
export const ARTIFACT_PUBLIC_KEY = "7sDWPyc3aLDOCTVfIdBv866qw2RAReolSei7YOV8aic=";