## 4. 完成定义

**执行结果（2026-12-01）**：T11 包契约 E2E＝CapabilityPackageContractIT（三类包上传→发布→市场下载字节逐位一致＋sha256/签名＋根清单唯一）；第三方同步/导入 E2E 由 CapabilitySkillSyncIT＋CapabilityConnectorImportIT 以本地假上游覆盖（来源/许可/icon_key/key_ref/逐项结果/幂等重放）；最终六门禁：terms 0、guardrails 仅 doc-links 既有基线红（零新增，主树 untracked 资产伪红归因）、console-check 0（294 用例）、cloud-test 0（246 XML）、pnpm build 0、git diff --check 0；报告＝verify-capability-market-redesign-2026-11.md；浏览器走查与客户端安装/授权登记「未执行，移交后续独立计划」。


- [x] `capability.json` 成为服务端扫描、第三方转换与后续客户端安装的唯一根清单。
- [x] `business_capability.source_*`、来源/名称唯一键与 `business_capability_import_request` 已由 V12 落地。
- [x] SkillHub/魔搭技能同步、魔搭 MCP 导入、手动 MCP 注册全部经服务端代理并逐项返回真实结果。
- [x] 控制台深海蓝主题、深色链接、运营概览、模型渠道、能力市场三页标杆：组件级/构建级通过（T7～T9 已合入只复核 96 用例；能力市场 UI 组件测试 28 用例）；真实浏览器交互走查未执行（无人值守无凭证），移交人工。
- [x] 三类能力卡均有品牌/默认图标，OpenAPI 未适配前无可点击入口。
- [x] 管理端连接器导入只生成草稿与 key_ref，不收集密钥、不宣称客户端可用。
- [x] 本计划未修改 `uwork-client/**`；客户端安装/授权/调用明确移交后续独立计划。
- [x] 管理端与服务端门禁通过，报告诚实记录未执行项。
