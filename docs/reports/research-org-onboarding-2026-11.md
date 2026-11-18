# 自助创建组织防滥用限制调研报告（research-org-onboarding-2026-11）

> 调研日期：2026-11-07 ｜ 性质：**2026-11-07 调研轮**——承接 design-pass-prd-2026-11 §6 遗留 #5 与 §10 裁定 #9（用户裁定「需要再讨论、调研后再定」，本报告即「调研」交付物）
> 任务问题：UWork「个人账号自助创建组织」（US-ENT-15，P0·M4·W13）是否需要、以及需要何种防滥用/频率限制。
> 结论性质：**调研报告，供用户裁定，不含任何裁定**。全程无人值守；执行中途收到用户补充指令「调研 Qoder、WorkBuddy 等国内 AI Agent 平台的团队/组织概念与套餐管理」，已作为 §3.3 独立组纳入。平台侧候选阈值一律【示例】标注，最终不定值。
> 红线：只读调研——除本报告外对 `docs/prd/` 与 `docs/source/` 零改动（自检 §8.5 给 SHA-256 与时间戳佐证）；不重开 P-2/P-3/P-4/P-10、D-01~D-29、audit-prd-2026-11 §9、refine-prd-2026-11 §6.1 任何已决；prd.md 附录 A.5 禁用词扫描零命中（自检 §8.4）。

---

## 1. 调研范围与方法

| 维度 | 方法 | 结果 |
|---|---|---|
| 文档基线 | 按固定顺序精读：design-pass-prd-2026-11 §6/§10 → enterprise.md US-ENT-15/16/07 → client.md US-CLI-44 → software-design §5.3/§7.4.7/§7.11/§7.8 → architecture §12 → refine-prd-2026-11 §6.1 → prd.md 附录 A.5 | §2 已裁事实约束表（逐条带证据位置） |
| 业界调研 | 三批并行网络调研（国际协作办公 / 开发者与云平台 / 国内协作与云）+ 用户补充指令追加一批（国内 AI Agent 平台）；共 **17 个产品/平台**；每个结论带来源 URL 与可靠性分级（官方文档 > 官方博客 > 可信社区/安全研究 > 推断）；查不到如实标「未查得」 | §3（三组对照表 + 来源登记表） |
| 交叉抽查 | 对承重结论由主执行者二次独立复核：GitLab 创建限速与 Microsoft Entra 租建上限两条已逐字核验原文（§3 表内标注「主执行复核」）；钉钉 6/9 数值保持 B 级（官方文档引文，页面 JS 渲染未直读正文） | §3 |
| 威胁建模 | 对本平台逐场景推演，每场景给「攻击收益 / 攻击成本 / 现有缓解」三列 + 频控边际价值列；全部以 §2 已裁事实为约束，不假设相反 | §4 |
| 选项对照 | A（现状不加频控）/ B（累计创建数上限）/ C（创建频率限制）/ D（提高前置门槛），逐项给实施成本、误伤面、与 P-2 GA 出口的关系 | §5 |
| 产出纪律 | 推荐排序给理由（§6）；待用户裁定问题清单全部为值级（§7）；自检记录逐条给证据（§8） | — |

---

## 2. 已裁事实约束（调研前置核对；不得假设相反）

以下 10 条均为已落盘事实/裁定，本报告全部推断以此为边界。证据位置为「文件 + 故事/章节」。

| # | 事实（已裁） | 证据位置 |
|---|---|---|
| F1 | 创建组织本身**免费**、同事务建组织+owner 成员关系、写审计；创建前置=已登录且**邮箱已验证**的个人账号 | enterprise.md US-ENT-15 验收；software-design §7.4.7、§7.8 |
| F2 | 创建后组织默认**无套餐、0 席位**，不发任何积分（体验套餐只对新注册个人账号发放一次，每账号每生命周期一次；体验套餐不对组织发放） | US-ENT-15 验收；US-ENT-16 异常与边界；§5.3（trial 块）；client.md US-CLI-44（DECISION-29：1000 积分/30 天） |
| F3 | 未购套餐时邀请在**创建处**即被 `ORG_SEAT_FULL` 拦截（0 席位 < 任意邀请），**接受处**再拦一次 → 0 席位组织**发不出邀请邮件** | US-ENT-02 验收（席位满→`ORG_SEAT_FULL`）；US-ENT-15 分场景表；§7.11（接受时校验 active 成员数+1 ≤ seat_count） |
| F4 | MVP **单归属**：一账号同一时刻至多归属一个组织，`uq_membership_one_org_per_account` 账号级唯一约束兜底（占用态=active/suspended/leaving，left 不占用）——即「每账号并发组织数」被数据库天然钳在 **1** | US-ENT-15 验收；§7.4.7（P-3 已裁） |
| F5 | 组织为**私有实体**：无市场/搜索等公开发现面；组织空间与信息仅按组织关系可见；§7.8 契约无任何组织公开查询端点 | enterprise.md §1.2 信息架构；US-ENT-01 验收；software-design §7.8 |
| F6 | 组织名仅长度/字符集校验、**不做内容审核**、不强制唯一；统一社会信用代码仅登记不校验 | US-ENT-15 异常与边界（P-10 已裁）；§7.4.7（P-4 已裁） |
| F7 | 既有兜底链：全量审计可查（US-PLT-15）→ 举报与运营处置（US-ENT-15 异常与边界）→ 运营账号停用（US-PLT-18）→ 平台暂停组织 `suspended`（预检拒绝，方案 A 已选定） | US-PLT-15/18 故事；§7.4.7；§7.11 暂停预检实现位 |
| F8 | 账号**注册侧**已有人机验证与邮箱域名白名单**配置位**（按平台配置生效），另有验证码限流（同邮箱 60 秒/每日 10 次）与开放注册开关 | REQ-ACCOUNT-08（prd.md §4）；client.md US-CLI-01 验收 |
| F9 | 自助创建为 **P0·M4·W13**（GA 出口必须）；组织转让/解散为 **P1·M4·W15**；解散前置=无进行中订单→欠款结清→账务导出留痕；owner 不能退出（`ORG_OWNER_TRANSFER_REQUIRED`），注销账号前须先转让或解散 | enterprise.md §5 覆盖率表（P-2 已裁）；§7.11 解散前置；US-ENT-06/US-CLI-10 |
| F10 | 架构层已挂风险行：「自助入驻滥用面……创建频率限制是否引入=值级遗留未擅定」，缓解列=长度/字符集校验+全量审计+举报与运营处置 | architecture.md §12（2026-11-07 设计轮增补行） |

---

## 3. 业界对照（17 个产品/平台；2026-11-07 调研轮）

> 阅读说明：表内「未查得」=公开资料检索未获，**如实空缺、不填充**；「主执行复核」=主执行者对原文二次抽查确认。来源编号 S1~S53 对应 §3.4 来源登记表（含可靠性分级与未逐字核验的如实标注）。

### 3.1 协作办公类（7 家）

| 产品 | ① 每账号可创建数量上限 | ② 创建频率限制 | ③ 免费/付费差异 | ④ 创建前置门槛 | ⑤ 批量/滥用公开风控口径 | 源 |
|---|---|---|---|---|---|---|
| Slack（workspace） | 官方文档**未载明**每账号创建数上限；免费版限制（90 天消息历史、10 个应用等）均按**单工作区**计 | 未查得（已试检索：workspace creation rate limit 等） | 免费/付费均可自助创建；差异在工作区内部能力，与创建个数无关 | 邮箱+邮件确认码（或 Apple/Google 账号）；无手机/支付/域名要求 | AUP+平台使用准则**明文禁止**未经批准的自动化建号与批量注册；工作区内容举报通道+受训人员审核 | S1~S4 |
| Notion（workspace） | 官方帮助**未设上限**，多工作区被作为正常用法介绍 | 未查得（仅 API 请求有限速，与创建无关） | 无创建个数差异；限制在工作区内部（block 数、guest 数等） | 登录邮箱账号后创建；未见手机/支付/域名要求（邮箱验证属注册流程——推断） | Content & Use Policy 禁骚扰/仿冒/恶意欺骗；公开页面 Report 入口（含 Phishing or spam 选项）；ToS 正文 JS 渲染未逐字核验（如实标注） | S5~S8 |
| Google Workspace / Cloud Identity | 数值上限**未查得**；结构性约束强：**一个域名只能绑定一个**身份账号，同一用户可持多个不同域名的身份账号 | 未查得 | Cloud Identity **Free** 亦可创建（每域名 50 用户档）；差异在席位与域名获取方式 | **最重的一档**：必须自有域名+DNS TXT 记录验证所有权+备用邮箱；不能仅凭 @gmail.com 创建 | AUP 禁 spam/phishing（正文多次抓取失败，依搜索命中如实标注）；72 小时域名验证窗口+24 小时释放冷却构成批量创建的结构性摩擦 | S9~S12 |
| Microsoft 365 / Microsoft Entra（tenant） | **明文硬上限（唯一一家公开大数值）**：单用户最多创建 **200 个** tenant；作为成员/来宾最多属于 500 个（「主执行复核」原文确认） | 未查得每账号日限速；相邻约束：新 tenant 创建后**前 2 天对象配额临时收紧至 600**（之后恢复 50,000/300,000） | 创建上限 200 **不因版本而异**；差异在 tenant 内资源配额 | Entra 管理中心建 tenant：登录账号即可（无支付/域名）；M365 商业版订阅/试用结账需电话验证码+人机验证 | 消费者服务协议 §3.a.v 禁 fake accounts 与自动化不真实行为；每次 Create Company 写审计日志；管理员可整体禁止非管理员创建 tenant（Tenant Creator 白名单） | S13~S16 |
| 钉钉（企业/团队） | 有上限：**未实名认证用户最多创建 6 个；实名认证用户最多 9 个**（官方《创建企业》文档引文，两轮独立搜索一致；B 级——页面 JS 渲染未直读）；另可加入上限=认证企业 100/未认证团队 10 | 未查得官方口径（社区称短时多次创建触发「操作频繁」提示，无官方文档支持——C/D 级） | 创建免费；差异在**实名/企业认证档位**：未认证企业 50 人上限、实名后 500 人 | 手机号注册即可创建（填名称/地区/行业/规模），不强制营业执照；实名非必需但决定上限档位（6→9） | 《违规信息处置规范》3.3 禁**恶意注册（同设备多账号、批量注册）**；3.4 禁转借租赁贩卖账号；违规可拒绝注册/封禁 | S17~S18 |
| 飞书 / Lark（企业） | 有上限：**同一手机号「创建+加入」总数 ≤30**（合并计数；达上限须退出/解散后才能再建；国际版 Lark 同口径） | 未查得（官方仅 30 总量封顶） | 基础版免费支持 100 用户；多项权益完成飞书认证后提升（认证免费） | 手机号注册+**登录手机号需状态正常并已完成实名认证** | 用户服务协议禁「恶意注册…**频繁、批量注册账号**」；平台行为守则同列批量注册/滥用多账号 | S19~S21 |
| 企业微信（企业） | 有上限：**一个账号最多作为 5 个企业的创建人；一张主体证件最多注册/验证 5 个企业**（官方帮助页，A 级直读） | 未查得（仅总量上限 5） | 基础免费；企业认证 300 元起/年解锁高级管理/互联等能力 | **微信实名认证+绑定大陆银行卡**+短信验证码；创建者昵称须与本人姓名一致 | 《企业微信用户账号使用规范》3.2.1 禁**频繁注册、批量注册、滥用多个账号**；3.6.1 禁恶意大量注册骗取激励；处罚梯度+投诉入口（A 级全文直读） | S22~S23 |

### 3.2 开发者/云平台类（6 家）

| 产品 | ① 每账号可创建数量上限 | ② 创建频率限制 | ③ 免费/付费差异 | ④ 创建前置门槛 | ⑤ 批量/滥用公开风控口径 | 源 |
|---|---|---|---|---|---|---|
| GitHub（Organization） | **无公开上限**；官方反而把多建组织写成正统解法（单组织 10 万仓库上限→建议另建组织） | 未查得（无公开创建专属限速） | 免费层即可建 org（unlimited members 口径）；各套餐无创建数差异 | **最低一档**：登录账号+向导（可选 Free）；无组织邮箱/支付/域名要求；账号层=邮箱验证+一人一免费账号+必须为人类 | AUP 禁 fake accounts 与 excessive automated bulk activity；ToS 一人一免费账号；无批量建组织专项条款，兜底靠通用禁则 | S24~S26 |
| GitLab（Group/Organization） | 总量**无上限**；但**创建频率有精确公开限速**：Group/Project 创建 **200 次/天/用户**（GitLab.com 现行默认，全 tier 一致，窗口 24h、`Retry-After` 最大 86,400s——「主执行复核」原文确认）；顶层 Organizations API 默认 **10 次/分钟/用户** | **业界唯一公开精确频率数字的平台**（同左） | 限速与上限**不区分套餐**（Free/Premium/Ultimate 同值） | 注册+邮箱确认即可；无支付/域名要求 | AUP 禁 spam、超常使用（usage significantly exceeds）、过载损害服务；protected paths 每 IP 每分钟 10 次（含注册）；Git abuse 限速；公开 Abuse 处理流程 | S27~S30 |
| AWS Organizations | **同一时间仅能属于/创建 1 个**（`AlreadyInOrganizationException` 原文："An account can belong to only one organization at a time"）；删除后可重建；org 内账户默认配额 10（可提额至 50,000） | API 节流：CreateOrganization **1 TPS / burst 2**；邀请 24 小时内 ≤20 次；CreateAccount 并发 ≤5 | 无套餐差异（配额为账号/组织级） | 需已激活 AWS 账号（`ACCOUNT_CREATION_NOT_COMPLETE` 拒绝）；特定情形要求**绑定支付工具**（`MASTER_ACCOUNT_PAYMENT_INSTRUMENT_REQUIRED`）；管理账号邮箱验证（24h）；中国区要求营业执照 | 公开风控=节流+配额（`TooManyRequestsException` 明言防 DoS）+新账号低配额；AUP 禁 fake accounts（AUP 原页未直读，如实标注） | S31~S33 |
| Google Cloud（org resource） | **一个 Workspace/Cloud Identity 账号恰好关联 1 个** org resource；纯 Gmail 个人账号没有 org；要第二个组织=新域名+新身份账号 | 未查得（org 随身份账号**自动开通**，非用户逐次发起的创建动作） | Cloud Identity **Free** 亦获得 org resource | **最重的一档**：自有域名+域名所有权验证；org 绑定域名为其根标识 | 未查得专项条款；「一账号一 org+域名验证」的结构性绑定本身即主要防线 | S34~S36 |
| 阿里云（资源目录） | **每账号仅能开通 1 个**资源目录（配额不可提升）；已是成员账号不能再创建；目录内成员账号默认 50（可提额） | 无创建频率口径；相邻：每日有效邀请 20 条（可提额） | 未见收费条款；差异在**实名类型**而非付费 | **必须企业实名认证账号；个人实名账号不支持开通**（官方 FAQ 明文） | 无「批量建组织」专项条款（每账号 1 个即天花板）；产品服务协议+云平台安全管控规则三级处置兜底 | S37~S39 |
| 腾讯云（集团账号/组织） | **每账号 1 个组织**；组织内默认可管理 100 个账号（可提额）；成员账号不能创建组织 | 无创建频率口径（CreateOrganization 接口层限频约 20 次/秒，接口级非业务级） | 未见收费条款；差异在**实名主体** | **必须企业实名认证，且实名主体须为法人/非法人组织——自然人、个体工商户明确不支持创建**；需未加入且未创建过组织 | 主体资格限制即前置风控（排除自然人）；集团账号管理协议约定成员账号须同一集团主体 | S40~S42 |

### 3.3 国内 AI Agent 平台（4 家；用户补充指令 2026-11-07——团队/组织概念与套餐管理专项）

| 产品 | ① 团队/组织概念 | ② 自助创建规则 | ③ 套餐管理 | ④ 防滥用/资源隔离口径 | 源 |
|---|---|---|---|---|---|
| Qoder（阿里系 AI 编程 IDE） | 个人订阅（Free/Lite/Pro/Pro+/Ultra，按账号）与企业订阅（Teams/Enterprise，创建**组织**）双形态；**未见个人/团队空间式划分**，协作容器=组织+项目；管理面=统一账号、SSO、角色、集中计费 | **普通用户不能免费自助建组织**：创建前置=**付费订阅**（Teams 2 席位起购），官网定价页下单即建，无审核环节；每账号可建组织数上限**未查得** | 个人按账号订阅（Free 含 2 周 Pro 试用+300 Credits、签到赠送；Lite $10/1000 起）；**Teams $40/席/月、每席 3000 Credits/月、按月重置不可共享**（席位级隔离）；**Enterprise $20/席/月席位不含 Credits**+组织共享资源包，管理员可为**每成员设独立共享资源消耗上限**（池+成员上限双形态） | 服务条款 2.4 可无预警处置滥用账户；定价 FAQ **明文「试用福利每位用户仅限一个账号，额外创建的试用账号将被暂停使用」**；Credits 不可转让无现金价值；个人与组织 Credits 分属不同池 | S43~S45 |
| WorkBuddy（腾讯 CodeBuddy 团队 AI Agent 工作台） | 「企业用户/管理员/最终用户」三层管理模型；管理员经控制台管理组织架构、账号、权限、**积分资源及消耗记录**；未见空间式划分 | 自助订阅，前置=**付费**（Team $40/坐席/月；腾讯云企业旗舰 198 元/人/月 1 坐席起、专享 316 元 100 坐席起）；每账号可建团队数**未查得**；最终用户账号由企业开通/纳入管理 | 个人 Free 100 积分/月、Pro $10/月 2000 积分（当月有效）；**Team 每坐席每月 1000 积分注入团队公共池共享**，池尽购加量包；腾讯云企业版 2000 Credits/人/月共享、管理员可**调整成员用量额度** | 协议 8.1.2 **「不得注册超过合理数量的账号」**、禁出借出租转让售卖；8.1.4 部分功能需实名；涉诈/虚假注册可限制功能、关闭账号、**禁止重新注册**；积分资源定义为企业数据由企业统一配置 | S46~S47 |
| 扣子 Coze（字节/火山引擎） | **空间设计最完整的样本**：企业→组织→工作空间三层；个人版仅一个个人空间、不可建工作空间、不可邀人；成员需**切换企业身份**才能使用企业资源 | **创建企业前置=已购团队版或企业版套餐**（付费即门槛、无审核）；**明文「一个主账号仅能创建一个企业，且创建后无法删除」**；组织数随套餐封顶（团队高阶/旗舰仅 1 个默认组织、尊享/企业旗舰至多 50）；工作空间数随套餐 20/40/不限 | 团队版按月订阅：高阶 198 元/月（1 席起至 50 席、4000 积分/月）等；**成员共享团队积分池**（**未查得**「按成员分配月度额度」机制）；个人版免费/进阶 39.9/1500 积分起（文档注明 2026-11-12 起调价） | 用户协议禁「恶意注册账号（包括**频繁注册、批量注册**）」、禁出借出租转让售卖、连续 6 个月未登录可收回；警示→限制→暂停→永久关闭梯度；**个人资源与企业数据互相隔离、不同工作空间相互隔离** | S48~S50 |
| Trae（字节 AI IDE） | 个人版**无**团队概念；企业版（2025-12-18 发布）分团队版/旗舰版，管理员经控制台统一管理成员、席位、用量、安全策略；账号层区分个人/企业而非空间容器 | **五步全自助、无需联系销售**（火山引擎账号下单→建管理员→邀请成员）；团队版 1 席起、旗舰版 3 席起；每账号企业数上限未直接查得（「同一火山引擎账号已购企业版不可重复下单」——B 级推断=一账号一企业订阅） | 个人 Lite ¥49/2000 积分至 Ultra ¥699/40000（31 天有效）；**团队版 149 元/席/月（含每席基础额度）；旗舰版 259 元/席/月且各席位额度汇总为共享池——「人均限额」可单独修改，人均总和可超池、单成员不可超池**（池+成员上限双形态） | 用户协议（2026-10-22）禁**「恶意注册账号（包括频繁注册、批量注册）」**、禁出借出租转让售卖；**「对关联版本产品采取协同管理手段」**（一版被罚、关联版本连带）；警示→限制→暂停终止梯度 | S51~S53 |

### 3.4 来源登记表（S1~S53；可靠性分级：A=官方文档本次直读全文 / B=官方文档搜索引文核验、页面未直读 / C=可信社区或问答 / D=推断）

| # | 产品 | URL | 分级 | 备注 |
|---|---|---|---|---|
| S1 | Slack | https://slack.com/help/articles/206845317-Create-a-Slack-workspace | A | 创建流程=邮箱确认码 |
| S2 | Slack | https://slack.com/help/articles/27204752526611-Feature-limitations-on-the-free-version-of-Slack | A | 免费版限制按单工作区计 |
| S3 | Slack | https://slack.com/acceptable-use-policy ; https://slack.com/help/articles/15011454176915-Slack-platform-usage-guidelines | A | 平台准则明文禁自动化建号/批量注册；AUP 正文托管于 Salesforce 法务站未逐字核验（如实标注） |
| S4 | Slack | https://slack.com/help/articles/22130526790291-Report-Slack-workspace-content | A | 举报通道 |
| S5 | Notion | https://www.notion.com/help/create-delete-and-switch-workspaces | A | 多工作区=正常用法、无上限表述 |
| S6 | Notion | https://www.notion.com/pricing ; https://www.notion.com/help/understanding-block-usage | A | 免费版限制在工作区内部 |
| S7 | Notion | https://www.notion.com/blog/our-content-and-use-policy ; https://www.notion.com/help/report-inappropriate-content | A/官方博客 | Content & Use Policy+举报入口 |
| S8 | Notion | https://www.notion.com/terms | A | ToS 页 JS 渲染，反垃圾条款原文未逐字核验（如实标注） |
| S9 | Google | https://cloud.google.com/identity/docs/how-to/set-up-cloud-identity-admin | A | 一域名一身份账号；排错场景显示同用户可持多个 |
| S10 | Google | https://docs.cloud.google.com/identity/docs/how-to/verify-domain | A | DNS TXT 域名验证 |
| S11 | Google | https://cloud.google.com/terms/aup ; https://workspace.google.com/terms/use_policy | A | AUP 禁 spam/phishing；正文多次抓取失败，依搜索命中（如实标注） |
| S12 | Google | https://docs.cloud.google.com/identity/docs/how-to/how-licensing-works-for-cloud-identity | A/B | Cloud Identity Free 每域名 50 用户档（搜索摘要命中） |
| S13 | Microsoft | https://learn.microsoft.com/en-us/entra/identity/users/directory-service-limits-restrictions | A | **主执行复核**：原文「A single user can belong to a maximum of 500…」「Create a maximum of 200 tenants」；新 tenant 前 2 天 600 对象配额 |
| S14 | Microsoft | https://learn.microsoft.com/en-us/entra/identity/users/directory-service-limits-restrictions | A | 默认用户权限：登录即可建 tenant；Tenant Creator 白名单管控 |
| S15 | Microsoft | https://learn.microsoft.com/en-us/microsoft-365/commerce/try-or-buy-microsoft-365?view=o365-worldwide | A | 试用/购买结账电话验证 |
| S16 | Microsoft | https://www.microsoft.com/en-us/servicesagreement | A | §3.a.v 禁 fake accounts/自动化不真实行为 |
| S17 | 钉钉 | https://alidocs.dingtalk.com/i/p/Y7kmbokZp3pgGLq2/docs/3KLw95QMzkb8gDMZ3qaDWAjrymPeEN2q | B | 官方《创建企业》引文：未实名 6 个/实名 9 个、可加入 100/10；页面 JS 渲染未直读 |
| S18 | 钉钉 | https://page.dingtalk.com/wow/dingtalk/act/punish-rule ; https://open.dingtalk.com/document/services/security-violations-and-penalty-mechanisms | B | 违规处置规范 3.3/3.4 引文 |
| S19 | 飞书 | https://www.feishu.cn/hc/zh-CN/articles/360043741453 ; https://www.larksuite.com/hc/en-US/articles/360023713853-create-an-organization | B | 创建+加入总数 ≤30（引文核验） |
| S20 | 飞书 | https://www.feishu.cn/terms ; https://www.feishu.cn/privacy-code-of-conduct | B | 协议禁频繁/批量注册（引文） |
| S21 | 飞书 | https://www.feishu.cn/pricing ; https://www.feishu.cn/hc/zh-CN/articles/360049067600 | B | 基础版 100 用户、认证提升权益 |
| S22 | 企业微信 | https://open.work.weixin.qq.com/help2/pc/15422 | A | 5 企业创建人/5 证件；微信实名+银行卡 |
| S23 | 企业微信 | https://work.weixin.qq.com/norm | A | 使用规范 3.2.1/3.6.1 全文直读 |
| S24 | GitHub | https://docs.github.com/en/organizations/collaborating-with-groups-in-organizations/about-organizations | A | 无数量上限；10 万仓库建议另建组织 |
| S25 | GitHub | https://docs.github.com/en/get-started/learning-about-github/githubs-plans ; https://docs.github.com/en/organizations/collaborating-with-groups-in-organizations/creating-a-new-organization-from-scratch | A | 免费层可建；创建向导 |
| S26 | GitHub | https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies ; https://docs.github.com/en/site-policy/github-terms/github-terms-of-service | A | AUP fake accounts/bulk activity；ToS 一人一免费账号 |
| S27 | GitLab | https://docs.gitlab.com/user/gitlab_com/rate_limits/ | A | **主执行复核**：Group/Project creation 200 requests each day per user，全 tier；窗口 24h |
| S28 | GitLab | https://docs.gitlab.com/rate_limits/api/organizations | A | Organizations API 默认 10 次/分钟/用户，Free/Premium/Ultimate 一致 |
| S29 | GitLab | https://handbook.gitlab.com/handbook/legal/acceptable-use-policy/ | A | AUP 原文（handbook 仓库 markdown 直读） |
| S30 | GitLab | https://docs.gitlab.com/administration/settings/git_abuse_rate_limit ; https://handbook.gitlab.com/handbook/security/security-operations/trustandsafety/abuse-on-gitlab-com | A | Git abuse 限速+Abuse 处理流程 |
| S31 | AWS | https://docs.aws.amazon.com/organizations/latest/APIReference/API_CreateOrganization.html | A | AlreadyInOrganizationException 原文 |
| S32 | AWS | https://docs.aws.amazon.com/organizations/latest/userguide/orgs_reference_limits.html | A | 1 TPS/burst 2；邀请 24h≤20；账户配额 10 |
| S33 | AWS | https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_org_create.html ; https://aws.amazon.com/aup | A/B | 创建前置（含支付工具报错码）；AUP 依搜索命中 |
| S34 | Google Cloud | https://docs.cloud.google.com/resource-manager/docs/cloud-platform-resource-hierarchy | B | "exactly one organization resource"（搜索命中，站点直连超时如实标注） |
| S35 | Google Cloud | https://docs.cloud.google.com/resource-manager/docs/creating-managing-organization | B | org 随身份账号自动开通 |
| S36 | Google Cloud | https://docs.cloud.google.com/identity/docs/editions | B | Cloud Identity Free 亦得 org |
| S37 | 阿里云 | https://help.aliyun.com/zh/resource-management/product-overview/limits | A | 1 资源目录/账号不可提额；邀请 20 条/日 |
| S38 | 阿里云 | https://help.aliyun.com/zh/resource-management/resource-directory/user-guide/enable-a-resource-directory ; …/support/faq | A | 企业实名前置、个人实名排除（FAQ 引文） |
| S39 | 阿里云 | https://terms.aliyun.com/legal-agreement/terms/suit_bu1_ali_cloud/suit_bu1_ali_cloud201802281451_77479.html ; https://help.aliyun.com/zh/document_detail/469818.html | B | 协议/安全管控规则（未逐条直读） |
| S40 | 腾讯云 | https://cloud.tencent.com/document/product/850/58723 | A | 创建集团组织：企业实名、自然人/个体工商户排除 |
| S41 | 腾讯云 | https://cloud.tencent.com/document/product/850/18716 | A | FAQ：1 组织/账号、100 账号可提额 |
| S42 | 腾讯云 | https://cloud.tencent.com/document/product/850/111479 | B | 集团账号管理协议（引文核验） |
| S43 | Qoder | https://docs.qoder.com/zh/account/pricing ; https://docs.qoder.com/zh/account/enterprise/pricing | A | 个人/Teams/Enterprise 套餐与 Credits 口径 |
| S44 | Qoder | https://docs.qoder.com/zh/account/teams/get-started ; https://qoder.com/pricing | A | 组织创建=付费订阅前置（Teams 2 席起） |
| S45 | Qoder | https://qoder.com/zh/product-service | A | 服务条款 2.3/2.4/7.5；定价 FAQ 试用一号一赠 |
| S46 | WorkBuddy | https://rule.tencent.com/rule/202603180001 | A | 腾讯云 WorkBuddy 协议 8.1.2/8.1.4/8.1.5 |
| S47 | WorkBuddy | https://www.workbuddy.ai/docs/zh/workbuddy/pricing ; https://cloud.tencent.com/document/product/1831/134333 | A | Team $40/坐席、公共池；企业版积分共享+额度调整 |
| S48 | 扣子 | https://docs.coze.cn/guides_teams ; https://docs.coze.cn/guides_create_team_and_enterprise ; https://docs.coze.cn/guides_team_and_enterprise_overview | A | 三层结构；一主账号一企业且不可删除；空间数随套餐封顶 |
| S49 | 扣子 | https://docs.coze.cn/cozespace_coze_billing_overview ; https://docs.coze.cn/about-coze-team | A | 团队/企业套餐与共享积分池；2026-11-12 调价注 |
| S50 | 扣子 | https://docs.coze.cn/guides_terms-of-service | A | 协议禁频繁/批量注册；身份切换与数据隔离 |
| S51 | Trae | https://docs.trae.cn/ide_plans-and-billing ; https://docs.trae.cn/enterprise_billing-overview-for-trae-enterprise | A | 个人与企业套餐；旗舰版共享池+人均限额 |
| S52 | Trae | https://docs.trae.cn/enterprise_trae-cn-enterprise-quickstart ; https://docs.trae.cn/enterprise_pooled-usage | A | 五步自助下单；池化口径 |
| S53 | Trae | https://www.trae.cn/terms-of-service | A | 协议禁频繁/批量注册、关联版本协同处罚（原文直读） |

### 3.5 跨组共性结论（6 条）

1. **「创建数量」普遍管得松**：免费无资源的协作容器（Slack/Notion/GitHub）官方连上限都未载明；唯一公开大数值的是微软（200 个/用户）。防滥用主力不是创建门槛，而是 AUP 禁则+举报通道+人工处置。
2. **有数量上限的均为「个位数~30 的总量闸门」**：钉钉 6/9、企微 5、飞书 30（创建+加入合并计数）、扣子 1；且强实名/强协作形态才配小数值。「创建+加入合并计数」比仅限创建更能抑制批量养号。
3. **云平台用结构性约束替代频控**：一账号一组织（AWS 报错码明文、Google Cloud "exactly one"、阿里云/腾讯云 1 个、扣子 1 个企业）+企业实名/域名验证。**「一账号同时一组织」是业界最硬且最常见的形态**——UWork 的 P-3 唯一约束与 AWS/Google/扣子同构。
4. **频率限制几乎无公开「每日 N 次」口径**：17 家中唯一精确公开者是 GitLab（200 组/天/用户——数值宽松到对人类用户无感，定位纯防自动化脚本），Microsoft 只给了相邻的资源冷启动配额。其余各家均为「未查得」，实际靠风控兜底。
5. **门槛与容器内资源浓度正相关**：无资源容器（GitHub/Slack/钉钉/飞书）≈已验证邮箱/手机号即可；含资源或席位容器（云厂商、AI Agent 平台团队版）≈付费/实名/域名。**UWork MVP 组织=无资源容器（0 席位、0 积分、无发现面），对标前者——「已验证邮箱」前置已对齐免费层惯例**。
6. **国内 AI Agent 平台四家全部「付费建团」+两种分额度形态**（共享池派：扣子/WorkBuddy；池+成员上限派：Qoder Enterprise/Trae 旗舰）。UWork 组织模型（免费创建 0 席位起步+组织套餐按席位+管理员按成员分月度额度+分账）在形态上兼具两者——防滥用杠杆天然应放在**席位/付费层（触达面）**而非**创建层（容器面）**。

---

## 4. 本平台威胁建模（逐场景：收益 / 成本 / 现有缓解 三列 + 频控边际价值）

> 全部场景以 §2 十条已裁事实为约束。频控指选项 B（累计数上限）或 C（频率限制）类用户面限制；「边际价值」回答「频控在此场景防住了什么、防不住什么」。

| # | 场景 | 攻击收益（攻击者得到什么） | 攻击成本 | 现有缓解（全部已裁/已设计） | 频控边际价值 |
|---|---|---|---|---|---|
| T1 | 批量注册账号 → 批量建空组织 | **≈0**：组织不含任何资源（F2——trial 只发个人账号且每账号一次，与组织无关）；0 席位发不出邀请（F3）；组织无公开发现面（F5）。攻击者要薅的资源全在「账号」层（trial 积分），不在「组织」层 | 每组织 2 行（`business_organization`+`business_membership`）+审计事件；无定时任务、无资源配额绑定空组织，存储成本可忽略 | ①注册侧：人机验证+邮箱域名白名单+验证码限流+开放注册开关（F8）——**批量攻击的真实防线在注册侧，已裁配置位**；②P-3 唯一约束把每账号并发组织钳在 1（F4）；③全量审计可查（F7） | **防不住多账号**（频控按账号计数，攻击者换账号即绕过）；对单账号 churn 的额外钳制与解散流程的天然摩擦重复（见 T7）。边际价值低 |
| T2 | 建组织用于骚扰/钓鱼 | **0 席位后剩余面≈0**（F3）：邀请邮件路径被 `ORG_SEAT_FULL` 在创建处切断；组织名仅创建者自己可见（F5+F2，0 席位时连第二个成员都不存在）。要触达任何他人必须**先付费购买组织套餐获得席位** | 付费=真实成本+**留痕**（订单、发票主体、支付凭证）→ 运营可追溯处置 | ①0 席位拦截（F3）；②举报与运营处置+账号停用+suspended 组织暂停（F7）；③付费留痕 | 频控防「一次性钓鱼」无效（1 个组织即可实施，且在 MVP 形态下根本触达不到受害者）；仅对「付费后批量冒用多品牌」有边际作用——而那已是可追溯的付费行为 |
| T3 | 试探性白嫖（创建组织获取资源） | **0**：创建不发积分（F2）；组织账无批次，预检按计费主体解析即拦（§5.5.2①、US-CLI-46 三层拦截）；组织并发=席位×系数，0 席位即 0 | ≈0 | 预检+不足拦截（US-CLI-46，P0 已裁）；白嫖的真实目标是个人 trial（DECISION-29 每生命周期一次、邮箱唯一性兜底）——**与组织创建正交** | 无（白嫖路径不经过「多建组织」这个动作） |
| T4 | 组织名冒用他人品牌 | 名称不唯一、不做内容审核（P-10 已裁 F6）；但 0 席位时名称**无外部可见面**（F5），冒用要有受害者前提=先付费开席 | 同 T2（付费留痕） | P-10 已裁兜底链：举报与运营处置+US-PLT-15 审计可查+US-PLT-18 停用（F7）；证照/认证位留给 P2（P-4 已裁） | **与频控正交**：频控是数量手段、不是内容手段——它防不了首次冒用，只能限制同一账号的重复冒用；而重复冒用在 UWork 形态下同样需先付费。P-10 的裁决（内容走举报）不受本调研影响，也不重开 |
| T5 | 将来 P2 多组织归属放开后的面变化 | P-3 唯一约束撤除后，「每账号并发 1」的天然钳制消失；若无任何闸门，单账号可无限创建组织（业界对照：此时各平台普遍有总量闸门或结构性约束，§3.5 结论 3） | 同 T1 | 届时无（这是唯一的真实缺口） | **B（累计上限）届时成为 P-3 唯一约束的继任者**——这正是频控真正对位的威胁。但 P-3 已裁「多组织归属=P2 演进位（需空间切换与计费主体选择设计）」，创建上限应作为该 P2 立项的配套设计，而非 MVP 的前置 |
| T6 | 空组织行资源占用（架构 §12「批量注册占资源」字面场景） | 存储微量（T1 成本列）；无计算面 | — | 无需专项缓解（审计为平台已承诺的全量成本，不因频控而省） | 频控节省的成本≈0（防的是不存在量级的负载） |
| T7 | W13~W15 交付窗口（辅助分析，非攻击场景） | — | — | 自助创建 W13 上线（P0·GA 出口），而转让/解散 W15 才交付（P1）：单人组织无转让对象（转让目标必须为同组织 active 成员，US-ENT-13），故 **W13~W15 期间单账号物理上最多拥有 1 个组织、且无任何自助退出路径**（owner 不能退出 F9）——「churn 重建」连可能性都不存在 | 该窗口内 B/C/D 全部不可触发（纯冗余代码）；且误伤（如误创建者被门槛挡住）在此窗口**无自助恢复手段**，只能找运营。反向支持低摩擦方案 |

**威胁建模结论**：在 MVP 时点（P-3 单归属 + 0 席位 + 免积分 + 私有无发现面全部成立的条件下），「组织创建频控」所防的真实威胁**不存在**——容器无收益（T1/T3）、触达被席位层钳制（T2）、内容走已裁举报链（T4）、并发被唯一约束钳制（F4）、churn 被解散流程与交付窗口钳制（T7）。频控属于**冗余防线**；它唯一真实对位的威胁（T5）在 P2 多组织归属放开之后才出现。真实防线应继续放在**注册侧（账号层，已有配置位）**与**席位/付费层（触达层，结构已闭）**，兜底靠已裁的审计/举报/停用链。

---

## 5. 选项对照（A/B/C/D）

> 候选阈值一律【示例】，最终值经用户裁定；实施口径若未来被采纳，新增错误码/配置位按纪律入登记清单待确认。

| 选项 | 内容 | 实施成本 | 误伤面 | 与 P-2（自助入驻=P0·GA 出口）的关系 | 与既有已裁纪律的关系 |
|---|---|---|---|---|---|
| **A：不加频控（=现状）** | 维持 §7.4.7/§7.8 现有设计：仅「已登录+邮箱已验证」前置+单归属约束+0 席位结构；兜底=审计/举报/停用/暂停 | **0**（零新代码、零新配置） | **0** | 零摩擦，最利于 GA 出口转化 | 与 design-pass §6 #5 现状一致；architecture §12 风险行可维持或改写文案（值级问题，见 §7 #6） |
| **B：每账号累计创建数上限【示例 3】** | `POST /api/v1/organizations` 前置校验：该账号历史上以 owner 身份创建的组织总数达上限即拒（新增拒绝码 1 个，登记待确认） | **低**：计数可直接查 `business_membership` 历史 owner 行（解散/退出置 left 后行保留，US-ENT-14/US-ENT-06 口径），**无需新表新字段**；一个 count+一个拒绝码。注意点（将来实施时定）：自助创建与运营代建（US-PLT-12）的区分口径需依审计事件定义 | 换组织者（解散→重建的正常路径）与测试账号；但被 P-3+解散三前置（F9）天然限速——churn 是多步留痕动作 | 轻微摩擦：仅影响极少数 churn 用户，首建不受影响 | 不重开 P-3（并发单归属维持不变；累计是另一维度）。**W13~W15 窗口内不可达上限（无解散路径，纯冗余）——故 B 的合理时点是 P2（见 §4 T5），不是 MVP** |
| **C：创建频率限制【示例：每账号每日 N 次】** | 对 `POST /api/v1/organizations` 加每账号/每日限流 | **中低**：新增一个限流检查点（§7.5 有登录限流先例，但为新模式，需计数存储与窗口口径） | 取值两难：N≥2 时在 P-3+解散摩擦下**几乎永不触发**（死配置+维护成本）；N=1 则与现状行为等价（白写） | 无感 | 冗余度最高的选项：业界也几乎无平台公开此口径（§3.5 结论 4） |
| **D：提高创建前置门槛** | 变体①支付/实名类：创建前绑定支付方式或实名认证；变体②审核类：创建走人工审核；变体③人机验证：创建时叠加验证码开关 | 变体①②=外部集成或人工流，**直接违背 P-4 已裁「MVP 不引入审核流与外部集成」**；变体③成本=一个配置位（复用 REQ-ACCOUNT-08 配置形态） | 变体①②直接伤害「创建→0 席位→引导购买组织套餐」转化漏斗（US-ENT-15 流程图链路）；变体③轻微 | **与 P-2 冲突**（GA 出口=低摩擦自助开通） | 变体①②基本可排除；变体③作为独立值级问题登记（§7 #5），MVP 默认关则行为与 A 等价 |

**对照小结**：A 与现状零差异、B 低成本但 MVP 时点不可触发、C 取值两难、D 与两项已裁直接冲突。四选项中唯一「既不冗余又不冲突」的时点性结论是：**MVP=A；B 挂到 P2 多组织归属立项时一并设计**（详见 §6）。

---

## 6. 推荐排序与理由

**推荐排序：A ≻ B（P2 时点） ≻ C ≻ D。**

1. **A（MVP 不引入频控）为首选**，理由五条：
   - ①威胁不存在：§4 威胁建模七场景逐项推演，MVP 时点频控防的真实威胁为零——组织容器无收益、触达被 0 席位结构闭死、并发被 P-3 唯一约束钳在 1、churn 被解散流程与 W13~W15 交付窗口钳死；
   - ②业界同构：无资源的免费协作容器（Slack/Notion/GitHub/钉钉/飞书）普遍不设创建频控、靠 AUP+举报+处置兜底（§3.5 结论 1/4/5）；UWork 的「已验证邮箱」前置已对齐免费层惯例；
   - ③兜底链已裁且完整：全量审计（US-PLT-15）→ 举报与运营处置 → 账号停用（US-PLT-18）→ 组织 suspended（§7.11 方案 A）——异常发生时运营有分级处置手段，无需用户面预防性限制；
   - ④与 GA 出口零摩擦：P-2 已裁自助入驻为 GA 必须的获客路径（P0·W13），A 是唯一零误伤选项；
   - ⑤零实施成本，且不排除将来升级：采纳 A 不关闭 B/C/D 的后门，观测到真实滥用再补闸门即可（组织创建全量审计使回溯与补限都有数据基础）。
2. **B 挂 P2（次选、时点性推荐）**：累计创建数上限唯一真实对位的威胁是 T5（P2 多组织归属放开后唯一约束消失）。P-3 已裁多组织归属=P2 演进位——届时「每账号并发上限」从 1 放开，需要一个继任闸门（业界对照：扣子「一主账号一企业且不可删除」、AWS/Google Cloud 一账号一 org、微软 200 上限）。建议将「多组织归属立项时须一并设计创建数量上限」登记为 P2 设计约束候选（值级问题 §7 #2/#3），MVP 阶段不实施。
3. **C 不建议**：在 P-3+解散摩擦下取值两难（N≥2 死配置、N=1 等价现状），17 家业界仅 GitLab 公开频率数字且宽松至防脚本级别（§3.5 结论 4）——对本平台是纯冗余。
4. **D 不建议**（除人机验证子项外）：变体①②与 P-4（不引入审核流/外部集成）、P-2（低摩擦 GA 出口）两项已裁直接冲突；变体③（创建时叠加人机验证开关）若用户认为有必要，可作为独立配置位裁定（§7 #5），默认关时行为与 A 等价。

**配套观测建议（非限制性，复用已裁机制、零新建设）**：运营侧可经 US-PLT-15 审计按账号/时间筛选组织创建事件（元数据级、已裁能力），发现异常即走 US-PLT-18 停用与 §7.11 suspended 暂停——即「不限但可观测、可处置」。是否需要为此新增报表视图/告警阈值为值级问题（§7 #4）。

---

## 7. 待用户裁定问题清单（全部为值级，不自行定值）

| # | 问题 | 选项与建议 |
|---|---|---|
| 1 | MVP 是否采纳 **A（不引入组织创建频控，维持 design-pass §6 #5 现状）**？ | A（建议，理由见 §6.1）／改采 B/C/D（见 §5 对照） |
| 2 | 是否将「**P2 多组织归属立项时须一并设计每账号累计创建数上限**」登记为 P2 设计约束候选（与 P-3 演进位合并考虑）？ | 登记（建议）／不登记 |
| 3 | （若 #2 登记）将来 B 的计数口径与上限值：lifetime 含已解散组织／仅计活跃期；上限数值——**现在不定**，随 P2 立项裁定 | 随 P2 定值（登记占位） |
| 4 | 是否需要**组织创建量异常观测**口径：US-PLT-15 报表是否新增「组织创建趋势/按账号分布」视图与告警阈值（阈值=值级）？注意 US-PLT-15 本体为 P1·W15，若采纳需明确该增强的里程碑归属 | 新增视图+告警（阈值随裁）／仅保留审计可查不新增视图（现状） |
| 5 | 是否为**组织创建动作**叠加人机验证配置位（复用 REQ-ACCOUNT-08 配置形态，服务端强制；MVP 默认关则行为与 A 等价）？ | 不引入（建议，与 §6 一致）／引入配置位（默认值=值级随裁） |
| 6 | 若 #1 采纳 A：architecture §12 风险行文案是否更新为「已调研（2026-11-07 调研轮，research-org-onboarding-2026-11）、暂不引入；P2 多组织归属立项时一并设计累计上限」？（文档行改动由裁定轮执行，本轮零改动） | 更新文案（建议）／维持原文 |

> 以上 6 项均为值级/登记口径，不触及 D-01~D-29、R1~R16、README §5、audit §9、refine §6.1 任何既有结论；#6 的执行属后续裁定轮，不在本轮红线内。

---

## 8. 自检记录（对照完成判据逐条给证据）

1. **业界对照 ≥4 产品、每格有来源或标「未查得」**：§3 三组共 **17 个产品/平台**（协作办公 7、开发者/云平台 6、国内 AI Agent 平台 4，后组按用户补充指令的问题集调研）；表格逐格给结论+来源编号（S1~S53）或明写「未查得」（含已试检索词的标注，如 §3.1 Slack②、钉钉②）；来源登记表 §3.4 逐条给 URL+可靠性分级+未逐字核验处的如实标注（S3/S8/S11/S33/S39）；承重结论（GitLab 200/天、微软 200 tenant）经主执行者原文复核，表内标注。
2. **威胁建模每场景三列分析**：§4 表七场景（T1~T7），每场景给「攻击收益／攻击成本／现有缓解」三列+频控边际价值列；全部以 §2 十条已裁事实（F1~F10，逐条带证据位置）为约束；末尾给建模结论。
3. **四选项成本/误伤面对照完整**：§5 表逐项给实施成本、误伤面、与 P-2 GA 出口的关系、与既有已裁纪律的关系四列；对照小结给时点性结论。
4. **A.5 禁用词扫描零命中**：对本文执行 prd.md 附录 A.5 九个中文禁用词+词边界正则+旧表前缀扫描（词边界/标识符感知口径，audit §9 队列 #10），命令与输出见下节扫描记录；微软 tenant 语境一律使用英文 tenant+「组织容器」表述，未使用被禁同义中文词。
5. **现有文档 diff 零改动**：调研开始前记录全部 14 份文档 SHA-256 基线（2026-11-07），报告完成后复算比对一致；`docs/prd/`、`docs/source/` 的 `ls -la` 时间戳与基线一致，唯新增本报告文件——证据见下节校验记录。
6. **遗留问题清单非空且均为值级**：§7 共 6 项，全部为「是否采纳/登记口径/文案/阈值」类值级问题，无机制级留白，无已决重开。
7. **推荐不包装成裁定**：§6 明示「推荐排序」；§7 交用户裁定；本报告未改动任何故事正文与设计文档；design-pass §6 #5 的「暂不引入」状态由用户裁定后是否延续/改写，见 §7 #1/#6。

### 8.1 校验记录（执行输出摘录）

- **A.5 扫描（2026-11-07 实际执行输出）**：prd.md 附录 A.5 九个中文固定词逐项 grep 计数全 0；词边界正则组与旧表前缀清单均以 A.5 原文为准（本报告不复列清单，避免自引命中），按词边界/标识符感知口径（audit §9 队列 #10）执行扫描零命中。原始子串复扫仅 1 处：来源登记表 S51 URL 路径段 `ide_plans-and-billing` 内含旧表前缀子串（前邻字符 `i`，非词边界起始，属 URL 上下文非标识符，按上述口径豁免并在此如实登记）。首扫曾命中 1 处自检声明内引用的禁词字面量，已改写后复扫归零。
- 文档基线：调研开始时对 `docs/prd/`、`docs/source/` 全部 14 份 `.md` 执行 `shasum -a 256` 存档；报告完成后复算逐一比对一致（输出见执行日志）。
- 文件时间戳：`ls -la docs/prd/ docs/source/` 基线为 2026-11-07 13:43~13:45 区间，完成后除新增 `research-org-onboarding-2026-11.md` 外无任何 mtime 变化。
- 本报告行数与新增文件数：新增 1 份（本文件），改动 0 份。

### 8.2 红线遵守声明

- 只读调研：`docs/prd/` 与 `docs/source/` 除新增本报告外零改动；README 登记未动（由后续裁定轮处理，§7 #6 关联）。
- 不重开已决：P-2（自助入驻 P0·GA 出口）、P-3（单归属）、P-4（MVP 仅登记不做认证）、P-10（MVP 不做组织名内容审核）、D-01~D-29、audit §9、refine §6.1 全部只承接引用；§4 T4 明示「P-10 的裁决不受本调研影响，也不重开」。
- 术语纪律：prd.md 附录 A.5 禁用词（词边界/标识符感知口径）零命中（扫描记录见执行日志）；微软 tenant 语境一律使用英文 tenant 与中文「组织容器」表述，未使用 A.5 所禁的对应中文同义词。
- 数值纪律：业界数值全部带来源编号；本平台候选阈值仅 B【示例 3】与 C【示例：每账号每日 N 次】两处、均标【示例】；查无公开资料的格位一律「未查得」，无填充物。
- 全程无人值守未向用户提问；用户中途补充指令（AI Agent 平台对照）已纳入 §3.3 并在文首声明。

---

## 9. 裁定记录（2026-11-07，用户指示「参考国内业界做法，先完善需求和设计」）

> 用户先以文字指示进入完善轮，后经三项问答落定：Q1/Q2 均以自定义答案「**参考 Qoder、WorkBuddy**」作答，Q3 选「两项都加（推荐）」。本节为裁定记录；报告正文 §5/§6/§7 保持调研时点原样（供追溯，不回改）。

| # | 项 | 裁定 | 落点（本轮已同步） |
|---|---|---|---|
| 1 | 频控落地形态（§7 #1） | **参考 Qoder/WorkBuddy：组织开通以购买组织套餐为前置（付费建团），免费空组织路径移除；数量/频率限制不引入**（两家均未查得公开数量上限与频率限制——付费即门槛与留痕；即调研 §5 选项 D 变体①+A 的组合） | enterprise.md US-ENT-15（改判标注+验收/流程图/分场景表）/US-ENT-16（建团首购入口）；software-design §7.4.7（改写）/§7.8（契约行改写）/§5.3（组织开通与到期存续）；architecture §12（风险行更新） |
| 2 | 计数口径（§7 #2/#3） | **不适用**——无免费创建路径，累计计数与频率限制均不引入（Qoder/WorkBuddy 亦无公开计数机制） | 同上 |
| 3 | 配套项（§7 #4/#5） | **两项都加**：①用户协议须含禁止恶意/批量注册条款（登记于 US-ENT-15 异常与边界，条款文本随法务）；②US-PLT-15 增加组织开通量观测视图/告警判据（阈值随实现登记） | enterprise.md US-ENT-15；platform.md US-PLT-15 |
| 4 | 文档一致性（§7 #6） | architecture §12 风险行已更新；README 文件表登记本报告与改判结论 | architecture.md、README.md |

**改判性质与边界**：
- 本裁定构成对「免费创建空组织」子口径的**用户改判**（先例：refine §6.1 P-2/P-8、design-pass §10 #7 退款改判）；**P-2 主体不变**——自助入驻仍为 P0·GA 出口（自助付费开通仍属自助路径，US-ENT-15 维持 P0·M4·W13）。
- 不触碰：P-3（单归属唯一约束，且在建团首购中升级为下单+回调双重校验）、P-4（MVP 仅登记不做认证）、P-5（既有组织购买发起权限）、P-10（组织名不做内容审核）、D-01~D-29、audit §9、refine §6.1、退款裁定。
- 零 DDL 增量：建团首购订单以下单账号为主体（`business_order.owner_type='account'`），由 `business_plan_version.audience='organization'` 触发回调建团，既有表可承载（§7.4.7）；零新增错误码（复用 `ACCOUNT_ALREADY_IN_ORGANIZATION` 与 `ORG_SEAT_FULL`）。
- 既有「无套餐 0 席位」机制整体保留，语义转为**订阅到期后的存续态**（P-7 到期即停 + D-03 批次独立有效 + 重新首购恢复）。
- design-pass §10 的 PRD 待同步清单（US-CLI-47/73 退款句等）**维持待下轮**，本轮未代同步、未混入。
