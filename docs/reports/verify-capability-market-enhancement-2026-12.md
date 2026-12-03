# 能力市场八项完善最终验收报告（2026-12）

> 结论：**通过（既有基线红项除外；真机项未覆盖）**。本报告取代 `docs/test-report.md` 旧稿的阶段结论；旧稿保留为过程证据。

## 1. 验收范围与环境

- **目标构建**：`f9c991838179367edd7b08542d346039bcbef4b9`（detached）。
- **工作树**：`/Users/flonchou/Code/GitCode/uwork/.worktrees/market-verify-2026-12`。
- **范围**：能力市场八项完善＋stdio，以及 G1/R1/R2/R3 修复；重点复测 F-01 对比度、F-02 客户端资产图标、F-03 JSON Bearer，以及 M1–M10 安全/并发/表单/生命周期负例。
- **环境**：macOS arm64；Node 24.22.1；Python 3.12；Java 25/26；MySQL 8.4；Chrome 158 CDP。
- **数据库**：全量单测使用 `CLOUD_DB=uwork_it_test1`；真实接口 IT 使用独立库 `uwork_e2e_market_verify`，通过 `SPRING_DATASOURCE_URL` 显式隔离。
- **浏览器方法**：管理端与客户端均在 `/tmp` 起预览桩，由独立 Chrome CDP 驱动真实路由页面；未接管共享浏览器配置目录。
- **改动纪律**：未修改生产代码、未提交。工作树仅新增本报告与 `docs/test-evidence/final/`；临时预览配置已移除。

## 2. 全量门禁

| 命令 | 真实退出码 | 结果 | 基线归因 / 证据 |
|---|---:|---|---|
| `CLOUD_DB=uwork_it_test1 make cloud-test` | **0** | Passed | 全量云端单测通过。`../test-evidence/final/logs/cloud-test.log` |
| `make console-check` | **0** | Passed | 默认并行执行 **46/46 文件通过**，无需串行兜底。`../test-evidence/final/logs/console-check.log` |
| `make client-check` | **0** | Passed | 类型检查通过，**122/122 测试文件通过**。`../test-evidence/final/logs/client-check.log` |
| `make kernel-test` | **2** | 基线红，零新增 | **9 failed / 733 passed / 4 errors**，落在既有 9–10F/4E 基线内；失败为 e2e/official/runtime 外部基建，4 个 sentinel setup error 均为本机陈旧 userData `LocalSchemaError: business_space 缺少 color, icon`。`../test-evidence/final/logs/kernel-test.log` |
| `make kernel-lint` | **0** | Passed | ruff＋mypy strict 全绿。`../test-evidence/final/logs/kernel-lint.log` |
| `make guardrails` | **2** | 基线红，零新增 | doc-links 恰为已知 **65 处**历史报告 assets 断链；禁用词零命中。`../test-evidence/final/logs/guardrails.log` |
| `make terms dep-direction kernel-budget client-retirement` | **0** | Passed | 其余护栏全绿。`../test-evidence/final/logs/guardrails-remaining.log` |

## 3. 定向复验

| 场景 | 预期 | 实际 | 状态 | 证据 |
|---|---|---|---|---|
| **D10a＋G1 市场资产图标** | `icon_key` 经本地读取面真渲染；`cardImages>0`、`capability-icons` 请求>0 | 插件卡 `cardImages=1`，观察到 `/api/v1/capability-icons/icon-uploaded` 请求；详情同步渲染资产图标 | Passed | `../test-evidence/final/client-market-icon-light.png`、`client-market-detail-icon.png`、`browser-dom-metrics.json` |
| **G1 我的能力资产图标** | 设置中心消费同一 `icon_key`，无图标回退类型 | 插件行 `rowImages=1`、资产请求=1；技能无图标时 `images=0/svgs=1/text=''` | Passed | `../test-evidence/final/client-settings-icon.png`、`browser-dom-metrics.json` |
| **F-01 亮暗对比度** | 真实运营页 11px“已发布/需授权”≥4.5:1 | 亮色最低 **4.76:1**，暗色最低 **5.62:1**，8/8 标签均达标 | Passed（闭合） | `../test-evidence/final/console-light-contrast.json`、`console-dark-contrast.json`、`console-connectors-light.png`、`console-connectors-dark.png` |
| **安全负例：SVG/CSP** | 恶意 SVG 变体拒；读取面 CSP 沙箱 | 严格白名单恶意变体全部拒；资产响应含 `X-Content-Type-Options: nosniff` 与 `Content-Security-Policy: default-src 'none'; sandbox` | Passed | `../test-evidence/final/logs/server-focused.log`、`server-focused-it.log` |
| **安全负例：SSRF** | 私网/回环/链路本地/非 HTTP 拒；重定向第二跳私网拒 | `SourceHttpClientTest` 8 例通过，含私网、重定向与协议负例 | Passed | `../test-evidence/final/server-unit-summary.json`、`logs/server-focused.log` |
| **安全负例：PNG 解码炸弹** | 小体积大尺寸 PNG 在解码前拒 | 声明 20000×20000 的极小 PNG 在读取 IHDR 后拒，未注册资产 | Passed | `../test-evidence/final/logs/server-focused.log` |
| **M1/M2/M5 内核生命周期** | 卸载后不可调用；安装/停用竞态串行；可选凭证缺失不阻断 | 定向 **69 例通过**，含卸载强制撤销、撤销失败重试、账号级变更锁、可选键省略 | Passed | `../test-evidence/final/logs/kernel-focused.log` |
| **M3 删除×发布并发＋审计** | 只出现合法串行结局，无孤儿行/悬挂版本；删除成功留审计 | `CapabilityAdminIT` 15 例通过；单跑并发用例为 delete 成功结局：能力/版本行均 0，`admin.capability.deleted` 审计 1 条 | Passed | `../test-evidence/final/server-focused-it-summary.json`、`m3-concurrent-audit.json`、`logs/m3-concurrent-audit.log` |
| **M6/M7 凭证待重试/跨设备** | `pushed=false` 持久化待补推；他设备密文不回传、三态 invalid、禁推送 | 客户端定向 5 文件通过，含 pending_push 往返、device mismatch invalid 与禁推送 | Passed | `../test-evidence/final/logs/client-focused.log` |
| **F-03 JSON Bearer** | 常见 `Authorization: Bearer …` 导入成功且零凭证值 | 浏览器提交成功；请求体为 `auth_type=bearer`、`key=API_TOKEN`、`name=Authorization`，哨兵 secret 不存在 | Passed（闭合） | `../test-evidence/final/mcp-request.json`、`browser-dom-metrics.json` |
| **m1/m2/m3 表单** | 图标写入保留分类/摘要；切无认证可提交；重复 header 拒 | 管理端定向 7 文件通过，覆盖 m1/m2/m3 | Passed | `../test-evidence/final/logs/console-focused.log` |
| **M4 同步资源可编辑** | 同步后 `GET draft/files` 含 SKILL.md＋references/scripts，内容可读 | `CapabilitySkillSyncIT` 10 例通过，含资源保留与草稿读取 | Passed | `../test-evidence/final/server-focused-it-summary.json` |
| **M10 编辑信息不清图标** | 保存展示字段时原样回传已有 `icon_key` | 浏览器保存请求体含 `icon_key:"icon-keep"`；组件与后端单测通过 | Passed | `../test-evidence/final/m10-icon-preserve.json`、`logs/console-focused.log` |
| **key_ref/stdio 回归** | dict 共锚、数组负例拒；spawn-env 真子进程/重放/过期/轮换/撤销 | 内核定向 69 例含 connector_launcher、connector_secrets、connector_directory 全绿 | Passed | `../test-evidence/final/logs/kernel-focused.log` |

服务端定向单测共 **80 例通过**；独立库真实接口 IT 共 **45 例通过**。汇总见 `../test-evidence/final/server-unit-summary.json`、`server-focused-it-summary.json`、`focused-summary.json`。

## 4. 浏览器走查与量测

### 4.1 管理端

- **空态**：插件空目录同屏仅 1 个虚线缺省区（新建卡），空态收为栅格内弱提示。  
  ![管理端空态](../test-evidence/final/console-empty-light.png)
- **删除**：草稿删除二次确认展示影响面；确认后列表刷新。  
  ![删除确认](../test-evidence/final/console-delete-confirm.png)
- **编辑器**：文件树含 SKILL.md/references；保存、发布各 1 个，编辑信息仅 1 个。  
  ![编辑器](../test-evidence/final/console-skill-editor.png)
- **MCP 表单与图标上传**：JSON Bearer 导入成功；密码输入 0；请求体零凭证值；上传 SVG 后即时预览并观察到资产读取请求。  
  ![MCP 表单与图标上传](../test-evidence/final/console-icon-upload.png)

### 4.2 客户端

- **市场卡/详情**：自定义资产图标真渲染；详情含来源、许可、版本历史与制品摘要。  
  ![市场资产图标](../test-evidence/final/client-market-icon-light.png)  
  ![详情资产图标](../test-evidence/final/client-market-detail-icon.png)
- **我的能力**：同一 `icon_key` 在设置中心真渲染。  
  ![我的能力资产图标](../test-evidence/final/client-settings-icon.png)
- **授权三态**：待授权/已授权/失效同时可见；弹窗只展示键名、用途、状态。  
  ![授权三态](../test-evidence/final/client-authorization-three-states.png)  
  ![授权弹窗](../test-evidence/final/client-authorization-modal.png)
- **亮暗×壁纸**：已覆盖 `light`、`dark`、`forest-mist`、`sea-sunset`、`mountain-breeze`、`night-galaxy` 六主题；代表截图为 `../test-evidence/final/client-market-light.png`、`client-market-dark.png`、`client-market-night-galaxy.png`，其余主题截图同目录。

### 4.3 对比度量测

量测方法：CDP 读取 computed style 与元素矩形，`Page.captureScreenshot` 取真实运营页/客户端页面的渲染背景像素；文字 alpha 与底色按层合成，再按 WCAG 相对亮度计算。所有被测 chip 字号均为 **11px**。

| 表面 | 最低对比度 | 结果 |
|---|---:|---|
| 管理端亮色运营页 | **4.76:1** | 8/8 ≥4.5 |
| 管理端暗色运营页 | **5.62:1** | 8/8 ≥4.5 |
| 客户端六主题 | **4.76:1** | 24/24 ≥4.5 |

逐项数据见 `../test-evidence/final/console-light-contrast.json`、`console-dark-contrast.json`、`client-all-contrast.json`；DOM 计数与请求证据见 `browser-dom-metrics.json`。

## 5. Findings

### 已闭合

1. **F-01 管理端小标签对比度**：已闭合。亮/暗真实运营页 11px 标签最低 4.76/5.62:1。
2. **F-02 客户端自定义图标未消费**：已闭合。D10a＋G1 后，市场卡、详情、我的能力页均渲染资产图标，无图标回退类型图标。
3. **F-03 JSON Bearer 导入被拒**：已闭合。常见 `Authorization` 配置可导入，凭证值丢弃，仅保留逻辑键与 header 元数据。

### 未发现新的阻断缺陷

本轮安全、并发、失败路径、表单与生命周期定向复验均通过；门禁红项仅为既有内核外部基建与 doc-links 基线。

## 6. 未覆盖与另期项

- **真机未覆盖**：Electron 系统钥匙串 safeStorage、真实主进程图标桥、stdio 授权/轮换/卸载的真机链路未验证；本轮以主进程/内核单测和浏览器预览桩验证，不宣称真机走查通过。
- **D10d 分页**：未实施，市场列表仍为 `size=100` 硬顶；按另期项披露。
- **孤儿图标回收**：能力删除不回收未被引用的图标资产；无回收端点/对账，按另期清理项披露。
- **OAuth 2.1**：本期置灰预留，未实现客户端授权流程。
- **内核基线债**：9 failed/4 errors 的外部基建与陈旧 userData 问题未修；本轮确认零新增。
- **建议另期复测**：真机可用后补 Electron safeStorage、图标桥与 stdio 全链路冒烟；若后续实施 D10d/孤儿图标回收，再补对应分页与清理负例。

## 7. 第二轮对抗负例复验（716fa75）

### 7.1 范围与最终结论

- **目标构建**：`716fa7537d71345223f1f525050326db7f5107b0`。
- **复验范围**：CRED2（B1–B4）、SEC2（M1/M5/m1/m3）、UI2（M4/m4），以及既有 D10a/G1、M4 草稿资源、M10 图标保留、F-03 JSON Bearer、删除/卸载/装配下一轮。
- **第二轮结论**：**通过（既有基线红项与真机未覆盖项除外）**。B1–B4、M1–M5、m1/m3/m4 均取得通过证据；未发现新的阻断缺陷。

### 7.2 全量门禁（真实退出码）

| 命令 | 真实退出码 | 结果 | 基线归因 / 证据 |
|---|---:|---|---|
| `CLOUD_DB=uwork_it_test1 make cloud-test` | **0** | Passed | `../test-evidence/final/round2/logs/cloud-test.log` |
| `make console-check` | **2（默认并行）** | 1 例既有 flaky，串行复跑通过 | 47 文件中 46 通过；唯一失败为 `EnterprisePages` 成员列表异步断言，单用例串行复跑 exit 0。`../test-evidence/final/round2/logs/console-check.log`、`console-check-flake-rerun.log` |
| `make client-check` | **2（默认并行）** | 1 例既有 flaky，串行复跑通过 | 124 文件中 123 通过；唯一失败为 `Chat.test.tsx` 权限卡回退断言，单用例串行复跑 exit 0。`../test-evidence/final/round2/logs/client-check.log`、`client-check-flake-rerun.log` |
| `make kernel-test` | **2** | 基线红，零新增 | **9 failed / 736 passed / 4 errors**，仍为既有 e2e/official/runtime 与陈旧 userData 基线。`../test-evidence/final/round2/logs/kernel-test.log` |
| `make kernel-lint` | **0** | Passed | `../test-evidence/final/round2/logs/kernel-lint.log` |
| `make guardrails` | **2** | 基线红，零新增 | doc-links 仍为已知 **65 处**；其余护栏 exit 0。`../test-evidence/final/round2/logs/guardrails.log`、`guardrails-remaining.log` |

### 7.3 第二轮负例与定向复验

| 用例 | 预期 | 实际 | 状态 | 证据 |
|---|---|---|---|---|
| **B1 切号窗口** | 载荷账号与当前/内核账号不一致时零凭证出网；发送后切号结果不作数；pending 保留 | 主进程定向测试通过，推送前/发送后两个窗口均无跨账号写入 | Passed | `../test-evidence/final/round2/logs/client-focused.log` |
| **B2 前缀** | Bearer 强制前缀一次；custom prefix 尾空格保留；CRLF/超长拒 | 内核前缀拼接、服务端 manifest 前缀与 CRLF 拒绝通过；临时 33 字符前缀探针通过 | Passed | `../test-evidence/final/round2/logs/kernel-focused.log`、`server-focused.log`、`b2-prefix-length-probe.log` |
| **B3 撤销最后可选 header** | 活实例收到空 map，旧头清空 | `_set_headers` 在可选键缺失/撤销后调用 `set_runtime_headers({})`，测试通过 | Passed | `../test-evidence/final/round2/logs/kernel-focused.log` |
| **B4 并发录入/撤销补推** | 已撤销凭证不被在途推送或 pending 补推复活 | 精确并发探针：录入推送在途→撤销→补推，最终条目与最后推送体均不含已撤销键 | Passed | `../test-evidence/final/round2/logs/b4-probe-final.log` |
| **M1 DNS rebinding** | 二跳解析到私网/元数据面在连接期拒；钉扎解析一次 | `SourceHttpClientTest` 11 例通过；钉桩域名仅解析 1 次，rebinding 第二跳被拒 | Passed | `../test-evidence/final/round2/server-unit-summary.json`、`logs/server-focused.log` |
| **M2 凭证刷新×停用** | 共享账号锁，刷新等待启停/卸载，不重新装配 | `connector_refresh` 与账号锁串行测试通过 | Passed | `../test-evidence/final/round2/logs/kernel-focused.log` |
| **M3 pending 退避** | 5s/15s 有界退避，成功清 pending | 主进程 fake-timer 测试通过 | Passed | `../test-evidence/final/round2/logs/client-focused.log` |
| **M4 市场外暗色 StatusTag** | 无市场根节点仍自持暗色作用域，11px 对比度≥4.5 | `/ops/overview` 真实路由 3 个“不可用”标签均 `data-mk-theme=dark`、`inMarket=false`，实测 **8.1:1** | Passed | `../test-evidence/final/round2/overview-dark-contrast.json`、`console-overview-dark-status.png` |
| **M5 同版本重传竞态** | 输家不删赢家归档 | 单测证明锁内拒绝且不 store/delete；真实 IT 探针并发重传均非 200，赢家归档字节不变 | Passed | `../test-evidence/final/round2/logs/server-focused.log`、`m5-reupload-probe.log` |
| **m1 导入回滚无图标残留** | 图标注册入同一事务，回滚清文件 | 导入事务顺序测试与图标服务 rollback 补偿测试通过 | Passed | `../test-evidence/final/round2/logs/server-focused.log` |
| **m3 xml:space** | 合法 `xml:space/xml:lang` 通过；evil/namespace 拒 | `CapabilityIconServiceTest` 16 例通过 | Passed | `../test-evidence/final/round2/server-unit-summary.json` |
| **m4 换键失败** | 先清旧图，迟到响应不覆盖新键；失败回退类型 | `IconKeyChange` 组件测试通过 | Passed | `../test-evidence/final/round2/logs/client-focused.log` |
| **既有 D10a/G1** | 市场/我的能力真渲染资产图标 | 市场 `cardImages=1`、设置页 `rowImages=1`，均有 `capability-icons` 请求 | Passed | `../test-evidence/final/round2/client-market-icon.png`、`client-settings-icon.png` |
| **既有 M4/M10** | 同步草稿含资源；编辑信息不清图标 | 隔离库 IT 10 例通过；M10 组件/后端投影测试通过 | Passed | `../test-evidence/final/round2/server-focused-it-summary.json`、`logs/console-focused.log` |
| **既有 F-03** | JSON Bearer 导入成功且零凭证值 | 浏览器成功；请求体 `auth_type=bearer`、`key=API_TOKEN`、`name=Authorization`，哨兵 secret 不存在 | Passed | `../test-evidence/final/round2/mcp-request.json`、`console-mcp-bearer-success.png` |
| **既有删除/卸载/装配下一轮** | 状态机、审计、撤销与运行时装配不回归 | 内核定向 51 例、隔离库 IT 46 例通过 | Passed | `../test-evidence/final/round2/logs/kernel-focused.log`、`server-focused-it-summary.json` |

服务端定向单测 **85 例通过**；隔离库真实接口 IT **46 例通过**；内核定向 **51 例通过**；管理端定向 **7 文件通过**；客户端定向 **7 文件通过**。汇总见 `../test-evidence/final/round2/round2-summary.json`。

### 7.4 第二轮走查证据

- **管理端**：空态仍仅 1 个虚线区；删除确认、编辑器文件树与单动作条均复验。  
  ![第二轮空态](../test-evidence/final/round2/console-empty-light.png)  
  ![第二轮删除确认](../test-evidence/final/round2/console-delete-confirm.png)  
  ![第二轮编辑器](../test-evidence/final/round2/console-skill-editor.png)
- **管理端亮暗**：市场标签亮色最低 4.76:1、暗色最低 5.62:1；市场外暗色概览 StatusTag 最低 8.1:1。  
  ![第二轮市场亮色](../test-evidence/final/round2/console-connectors-light.png)  
  ![第二轮市场暗色](../test-evidence/final/round2/console-connectors-dark.png)  
  ![第二轮市场外暗色 StatusTag](../test-evidence/final/round2/console-overview-dark-status.png)
- **MCP 表单**：JSON Bearer 导入成功，零凭证值。  
  ![第二轮 MCP Bearer 成功](../test-evidence/final/round2/console-mcp-bearer-success.png)
- **客户端**：市场与我的能力资产图标真渲染；授权三态保留；六主题标签最低 4.76:1。  
  ![第二轮市场资产图标](../test-evidence/final/round2/client-market-icon.png)  
  ![第二轮我的能力资产图标](../test-evidence/final/round2/client-settings-icon.png)  
  ![第二轮授权三态](../test-evidence/final/round2/client-authorization-three-states.png)

逐项对比度见 `../test-evidence/final/round2/console-light-contrast.json`、`console-dark-contrast.json`、`overview-dark-contrast.json`、`client-all-contrast.json`。

### 7.5 未覆盖与另期清单（第二轮更新）

- **D10d 分页**：未实施，仍为 `size=100` 硬顶。
- **孤儿图标回收**：未实施回收端点/对账。
- **OAuth 2.1**：置灰预留，未实现客户端授权流程。
- **真机**：Electron safeStorage、真实主进程图标桥、stdio 授权/轮换/卸载真机链路仍未覆盖。
- **B1 绝对零窗口**：当前已覆盖推送前/发送后切号；若要做到切号与 `auth.ts` 票据获取之间的绝对零窗口，需将 M6 凭证推送迁移到 auth 会话，按另期架构项处理。
- **M6 转 auth 会话**：当前凭证推送仍走独立 IPC/补推链；迁移到 auth 会话需另行设计与验收。
- **retired-delete 待裁决**：retired 能力删除的产品语义仍需负责人最终裁决，当前按既有实现验收。

## 8. 最终结论

**通过（既有基线红项、真机未覆盖与已列另期项除外）。** 两轮修复后，F-01/F-02/F-03 与 B1–B4、M1–M5、m1/m3/m4 均闭合；全量门禁无新增确定性失败，默认并行 flaky 项串行复跑均通过。未发现新的阻断缺陷。

## 9. 收口复验（714df27）

### 9.1 范围与结论

- **目标构建**：`714df273810ef52a36f65cd407320b5f28a3e6bb`。
- **复验范围**：CRED3（B1/M1/M3）、SEC3（M2/m1）、UI3（m2/m3）、m5 慢 MCP，以及既有 D10a/G1、装配下一轮、stdio spawn-env、删除/卸载、F-03、对比度。
- **收口结论**：**通过（剩余 5 个内核外部基建失败与真机/另期项除外）**。干净 `UWORK_DATA_ROOT` 消除了旧 userData 的 4 个 sentinel error 及 4 个连带失败，剩余 5 个 e2e/official 失败均为既有外部基建。

### 9.2 全量门禁（真实退出码）

| 命令 | 真实退出码 | 结果 | 基线归因 / 证据 |
|---|---:|---|---|
| `CLOUD_DB=uwork_it_test1 make cloud-test` | **0** | Passed | `../test-evidence/final/round3/logs/cloud-test.log` |
| `make console-check` | **0（单独重跑）** | Passed | 首次并行任务被运行环境终止，无测试结论；单独重跑 **47/47 文件通过**。`../test-evidence/final/round3/logs/console-check-rerun.log` |
| `make client-check` | **0（单独重跑）** | Passed | 首次并行任务被运行环境终止，无测试结论；单独重跑 **125/125 文件通过**。`../test-evidence/final/round3/logs/client-check-rerun.log` |
| `UWORK_DATA_ROOT=<全新临时目录> make kernel-test` | **2** | 基线红，零新增 | **5 failed / 749 passed / 0 errors**；剩余为 e2e_l1/e2e_l1b/e2e_l5_client/official_stream_frames 外部基建。干净数据根后 sentinel 4 errors 消失。`../test-evidence/final/round3/logs/kernel-test-clean-root-rerun.log` |
| `make kernel-lint` | **0** | Passed | `../test-evidence/final/round3/logs/kernel-lint.log` |
| `make guardrails` | **2** | 基线红，零新增 | doc-links 仍为已知 **65 处**；其余护栏 exit 0。`../test-evidence/final/round3/logs/guardrails.log`、`guardrails-remaining.log` |

### 9.3 收口负例与定向复验

| 用例 | 预期 | 实际 | 状态 | 证据 |
|---|---|---|---|---|
| **B1 ensureKernel 切号/无账号** | 切号 409 拒签、零跨账号请求；无账号 401 | `auth-ticket` 定向测试通过 | Passed | `../test-evidence/final/round3/logs/client-focused.log` |
| **M1 登录窗口补推** | 按内核运行时账号补推既有凭证；迟到旧账号回调零调用 | 主进程定向测试通过 | Passed | `../test-evidence/final/round3/logs/client-focused.log` |
| **M2 prefix 三层同锚** | CRLF/非 ASCII/33 字符在制品扫描、内核解析、注入面均拒；Bearer/Basic 合法通过 | `ArtifactScannerTest`、`test_connector_directory`、`test_prefix_validation_matches_server_anchor` 通过 | Passed | `../test-evidence/final/round3/server-unit-summary.json`、`logs/kernel-focused.log` |
| **M3 刷新失败** | 502 `refresh_failed`＋pending 保留；退避恢复后清标记 | 内核端点与主进程 fake-timer 测试通过 | Passed | `../test-evidence/final/round3/logs/kernel-focused.log`、`client-focused.log` |
| **m1 commit 失败补偿** | version absent 删自写归档；present 保留不误删 | `CapabilityAdminServiceTest` 两个 commit 边界用例通过 | Passed | `../test-evidence/final/round3/logs/server-focused.log` |
| **m2 图标现值缺失** | 查询失败/未命中跳过图标更新，零调用并告警 | 管理端定向测试通过 | Passed | `../test-evidence/final/round3/logs/console-focused.log` |
| **m3 首帧回退** | 换键首个渲染期返回类型兜底，不残留旧图一帧 | `IconKeyChange` 渲染期日志断言通过 | Passed | `../test-evidence/final/round3/logs/client-focused.log` |
| **m5 慢 MCP** | 单能力超时释放账号锁，不阻塞其它变更 | 慢 MCP 10s 模拟在 0.2s 超时后释放，后续变更 <2s 进入 | Passed | `../test-evidence/final/round3/logs/kernel-focused.log` |
| **既有 D10a/G1** | 市场/我的能力资产图标真渲染 | 市场 `cardImages=1`、设置页 `rowImages=1`，均有资产请求 | Passed | `../test-evidence/final/round3/client-market-icon.png`、`client-settings-icon.png` |
| **既有装配/stdio/删除卸载** | 下一轮生效、spawn-env 零明文/重放/更新重建、删除审计与卸载撤销不回归 | 内核定向 **56 例通过**；隔离库 IT **46 例通过** | Passed | `../test-evidence/final/round3/logs/kernel-focused.log`、`server-focused-it-summary.json` |
| **既有 F-03/对比度** | JSON Bearer 零凭证；亮暗标签≥4.5 | 定向测试通过；管理端亮/暗最低 4.76/5.62:1，市场外暗色 8.1:1，客户端六主题最低 4.76:1 | Passed | `../test-evidence/final/round3/console-light-contrast.json`、`console-dark-contrast.json`、`overview-dark-contrast.json`、`client-all-contrast.json` |

服务端定向单测 **72 例通过**；隔离库真实接口 IT **46 例通过**；内核定向 **56 例通过**；管理端定向 **5 文件通过**；客户端定向 **8 文件通过**。汇总见 `../test-evidence/final/round3/round3-summary.json`。

### 9.4 收口走查证据

- **管理端亮暗**：市场标签与市场外暗色 StatusTag 均达标。  
  ![收口市场亮色](../test-evidence/final/round3/console-connectors-light.png)  
  ![收口市场暗色](../test-evidence/final/round3/console-connectors-dark.png)  
  ![收口市场外暗色 StatusTag](../test-evidence/final/round3/console-overview-dark-status.png)
- **客户端**：市场与我的能力资产图标真渲染；六主题标签最低 4.76:1。  
  ![收口市场资产图标](../test-evidence/final/round3/client-market-icon.png)  
  ![收口我的能力资产图标](../test-evidence/final/round3/client-settings-icon.png)

### 9.5 未覆盖与另期清单（收口更新）

- **D10d 分页**：未实施，仍为 `size=100` 硬顶。
- **孤儿图标回收**：未实施回收端点/对账。
- **OAuth 2.1**：置灰预留，未实现客户端授权流程。
- **真机**：Electron safeStorage、真实主进程图标桥、stdio 授权/轮换/卸载真机链路仍未覆盖。
- **M6 转 auth 会话**：当前凭证推送仍走独立 IPC/补推链；迁移到 auth 会话需另行设计与验收。
- **retired-delete 待裁决**：retired 能力删除的产品语义仍需负责人最终裁决。
- **生成面 prefix 非可见 ASCII**：表单/服务端生成面已拒 CRLF 与超长；非可见 ASCII 的最终兜底由**制品扫描＋内核注入面**同锚校验承担，三层负例均已通过。

## 10. 最终结论

**通过（剩余 5 个内核外部基建失败、真机未覆盖与已列另期项除外）。** 收口负例 B1/M1/M2/M3/m1/m2/m3/m5 全部通过；干净数据根后内核为 5 failed/749 passed/0 errors，剩余失败均为既有 e2e/official 基建。未发现新的阻断缺陷。

## 11. FINAL 泳道复验（18c600e，合入 23690e8）

### 11.1 范围与结论

- **目标构建**：`23690e843d3c34933692f391368abbd4271ec12a`（FINAL 修复提交 `18c600e`）。
- **范围**：退出重启屏障恢复（仅 `onReady` 豁免）、重建失败标 `refresh`→502＋pending、补偿锁内删除；复用同构建已完成的八项与三轮收口证据。
- **结论**：**通过（既有基线红、真机未覆盖、已登记另期项除外）**。

### 11.2 门禁退出码与抖动归因

| 命令 | 真实退出码 | 结果 | 归因 / 证据 |
|---|---:|---|---|
| `make cloud-test`（FINAL 首跑） | **1** | 抖动 | 13 个 mail 相关 `NoClassDefFound`（`SmtpTestServer`/匿名类），非市场逻辑。`../test-evidence/final/final-lane/final-cloud-test.log` |
| `make cloud-test`（FINAL 重跑） | **0** | Passed | 全量云端单测通过（`CLOUD_EXIT=0`）。`../test-evidence/final/final-lane/final-cloud-test2.log` |
| `make client-check`（FINAL 首跑） | **1** | 抖动 | `AccountMenu` 退出登录时序 1 例失败。`../test-evidence/final/final-lane/final-client-check.log` |
| `make client-check`（FINAL 重跑） | **0** | Passed | **126/126 文件、948/948 例通过**，含 `auth-restart` 2 例。`../test-evidence/final/final-lane/final-client-check2.log` |
| `make kernel-test`（FINAL，旧 userData） | **2** | 基线红 | **10 failed / 742 passed / 4 errors**，为既有 e2e/official＋陈旧 userData。`../test-evidence/final/final-lane/final-kernel-test.log` |
| 干净 `UWORK_DATA_ROOT` 复跑（714df27 收口） | **2** | 基线红，零新增 | **5 failed / 749 passed / 0 errors**；建议 FINAL 后续同样用干净数据根复跑以消除 4E。`../test-evidence/final/round3/logs/kernel-test-clean-root-rerun.log` |
| `make kernel-lint`（FINAL） | **0** | Passed | `../test-evidence/final/final-lane/kernel-lint.log` |
| `make doc-links` | **2** | 基线红 | 已知 **65 处**历史报告 assets 断链。`../test-evidence/final/final-lane/final-doclinks.log` |
| `make terms dep-direction kernel-budget client-retirement`（FINAL） | **0** | Passed | `../test-evidence/final/final-lane/guardrails-remaining.log` |
| `make console-check` | **0（复用收口）** | Passed | FINAL 未改 console；复用 714df27 收口 **47/47 文件通过**。`../test-evidence/final/round3/logs/console-check-rerun.log` |

### 11.3 FINAL 负例复验

| 用例 | 预期 | 实际 | 状态 | 证据 |
|---|---|---|---|---|
| **M1 退出重启屏障恢复** | 普通 IPC 等待退出重启完成，不打旧端口；仅账号启动 `onReady` 链豁免，避免与排队重启互锁 | `auth-restart` 2 例通过 | Passed | `../test-evidence/final/final-lane/m1-auth-restart.log` |
| **M2 重建失败标 refresh** | 重建失败/超时均标 `refresh`，上抛 502，主进程保留 pending 并退避重试 | `test_refresh_rebuild_failure_marked_refresh`、`test_refresh_rebuild_timeout_marked_refresh` 通过 | Passed | `../test-evidence/final/final-lane/m2-refresh-negative.log` |
| **M3 补偿锁内删除** | 补偿探针在锁内先删自写归档，再提交探针事务；InOrder 验证顺序 | `compensationDeletesInsideProbeLockBeforeCommit` 通过 | Passed | `../test-evidence/final/final-lane/m3-compensation-lock.log` |

### 11.4 未覆盖与另期清单（FINAL 更新）

- **kernel 10F/4E 环境基线**：建议用干净 `UWORK_DATA_ROOT` 复跑；收口已证明可降至 5F/0E。
- **doc-links 65 基线**：历史报告 assets 断链，未修。
- **真机/Electron safeStorage/TLS 真实证书/登录态真实页走查**：未覆盖；当前以单测、预览桩与 CDP 量测为据。
- **M4 prefix 生成面同锚**：生成面与扫描/注入同锚的最终统一仍登记为另期完善项。
- **M5 逐客户端限时**：当前为单能力超时＋账号锁有界释放；逐客户端细粒度限时另期。
- **m1 remove/ensure 超时**：remove/ensure 路径的独立超时边界另期。
- **D10d 分页**：未实施，仍为 `size=100` 硬顶。
- **孤儿图标回收**：未实施回收端点/对账。
- **OAuth 2.1**：置灰预留。
- **M6 转 auth 会话**：凭证推送迁移到 auth 会话另期。
- **retired-delete 待裁决**：产品语义待负责人最终裁决。

## 12. 最终结论

**八项需求＋两轮安全/可靠性修复已实现并定向复验；通过（既有基线红、真机未覆盖、已登记另期项除外）。** FINAL 的 M1/M2/M3 负例全部通过；mail `NoClassDefFound` 与 `AccountMenu` 时序抖动均单跑/重跑转绿。未发现新的阻断缺陷。



