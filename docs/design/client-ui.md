# 客户端统一 UI&UX 设计（client-ui）

> 文档角色：uwork-client 渲染层视觉与交互的唯一真源｜状态：基线 v1（2026-11-23 重设计轮）｜上游：[architecture.md](architecture.md) §13.5、[software-design.md](software-design.md) §11.1｜平行文档：[console-ui.md](console-ui.md)（console 端，不共用本表 token）。
> 术语口径：[glossary.md](glossary.md) A.2.8「外观／皮肤」。需求判据仍回指 [client.md](client.md) 三端故事 Given/When/Then。

## 1. 艺术方向与原则

- **纸墨方向**：政务文书的纸感——暖米白表面族＋墨色文本＋黛青主色＋朱砂印点缀。朱砂只承担品牌印章与装饰（标识、认证页氛围、头像渐变），**不承担语义错误**（错误另有状态色）。
- 去 Web 管理端化：桌面高密度（正文 14、元信息 ≥12、字距 -0.005em）；无面包屑；每页一个主任务、一个视觉入口。
- 实色表面＋阴影层级＋氛围光池承担分区与深度；**全仓禁 backdrop-filter/vibrancy**（唯一例外：认证页品牌面装饰极光的 blur 滤镜）。
- 渐变配额制：同屏 hero 渐变 ≤1、渐变文字 ≤1 且不同屏；导航/侧栏/气泡/表格零渐变。
- 对标取证（2026-11-23 源码级）：WorkDeck（token 两轴与表面递进）、QwenPaw（暖中性画布＋accent 克制＋单行工具卡）、Octop（双属性换肤＋过程折叠条）、CodeX 桌面端（纸感极简与阅读列宽）。借鉴机制不搬消费级配色。

## 2. 应用外壳与窗口

- 结构：锚色侧栏 232px（折叠 64px）＋主卡（四边 6px 间隙环露 sunken 底板、圆角 14、1px 描边、xs 影）。分区靠色阶差，不由分隔线承担。
- 侧栏：顶部 48px 拖拽区（macOS 红绿灯内嵌，主进程 `trafficLightPosition {x:16,y:18}`）→ 品牌行（朱砂印＋字标）→「新会话」实底主钮（每次新建会话，各落按会话默认空间）→ 会话/空间两组列表（US-CLI-16：上组「按会话」平铺、下组「自定义空间」可展开，两组头部可收起；空间行带管理入口进 `/workspace?space=`；折叠态不渲染；内核不可达时显式报不可用并可重试，不伪装空态）→ 分组导航（工作台／能力／账号）→ 底部账户行（头像＋邮箱＋行尾设置图标入口，2026-11-23 用户裁定；折叠态纵向堆叠）。
- 窗口：1280×820、min 960×640；macOS `titleBarStyle: hidden`；`backgroundColor` 同步当前皮肤 sunken 值；首帧种子经建窗 URL `uwBrightness/uwTheme` 传入，index.html 内联脚本首帧前落 data 属性。
- 游客面（计费公开浏览）：slim 顶栏＋主卡，无侧栏。
- 浮层（Modal/Dropdown/Popover/Tooltip）一律 `-webkit-app-region: no-drag`。

## 3. Token 体系与换肤

- 四层：L0 种子 → L1 antd 算法派生（禁自造色阶）→ L2 语义 token `--uw-*`（**唯一声明处 `src/renderer/src/theme/tokens.css`**）→ L3 组件只引用 L2/L1。**组件零色值字面量、零 isDark 分支**。
- 两轴：`data-uw-brightness="light|dark"` × `data-uw-theme="<皮肤id>"`，挂 `<html>`；切换只改属性与 ConfigProvider 种子，不重渲染业务树。
- 皮肤＝稀疏覆盖层 `theme/skins/<id>.css`，**白名单**＝`theme/skins.ts` `SURFACE_TOKENS`（表面族/描边/动作/选中/面级悬停/渐变/氛围）；文字、状态色、图表色、几何不开放覆盖。内置：纸墨（default）、黛山（dai）。
- antd 桥接（`theme.ts`）：algorithm 按明度；`colorPrimary`＝皮肤种子（暗档喂校准量）；alias 钉 `var(--uw-bg-container/elevated/canvas/mask/tooltip)`、描边、链接、`boxShadowSecondary`；组件层 Button 只钉字重 500（外观单一真相＝算法＋种子）。
- 对比度断言面：`APPEARANCE_TOKEN_MATRIX`（默认皮肤四值）正文/次级文本对容器/页面背景 ≥4.5（WCAG AA），测试看守。
- 表面梯规范（A-1 重设计 2026-11-23）：两轴各锚定单一色相（亮轴暖纸、暗轴墨绿；皮肤暗轴随其主色相——黛山靛蓝），表面六档 sunken→layout→sidebar→canvas→container→elevated 相邻 ΔL*≥2（暗轴 2.0~5.3），海拔只升不降；侧栏为独立锚面、与画布 ΔL*≥2.5（修正前暗轴两者仅差 0.4，整窗糊成一片——「深黑块」观感的结构性根因）。亮轴海拔差由阴影补强（elevated 档 ΔL 小为常态）；暗轴 hero 带取 container→canvas 间洗染、与画布可辨。遮罩与提示底为功能件，不入表面梯。
- 暗轴表面梯取值：默认皮肤 #131813→#171c16→#1d231c→#232921→#2b332a→#343d32；黛山 #10131c→#141826→#1a1f31→#1f2539→#28304a→#323b59。亮轴经同规范复核达标，取值不变。
- 主色双职分离：填充用 `--uw-action-primary`，文字/图标用 `--uw-action-primary-text`；divider 恒 `color-mix(in srgb, var(--uw-text-primary) 10%, transparent)`。
- 持久化：`settings.device.json` `appearance.mode`/`appearance.theme`（§11.1）；App 启动同批恢复；设置页即时生效。

## 4. 交互态

- 选中双通道：底色＋至少一个非颜色通道（字重 500／左缘指示条）；侧栏与列表行选中＝`--uw-selected-bg`＋`--uw-selected-fg`＋字重＋指示条。
- hover ≠ selected：面级（卡片）用 `--uw-hover-brand` 品牌淡染；控件级用 `--uw-hover-bg` 中性洗染；侧栏行 hover 用 `--uw-nav-item-bg`。
- 焦点环统一 `:focus-visible` → `--uw-action-ring`；禁裸 `:focus`。
- 按钮三档同层级同高（页面 36／卡片 32／行内 24）；点击目标 ≥24×24。
- 危险操作二次确认（退出登录/退订/删除）；终态提示用气泡内弱化文字，禁顶部横幅与 Alert 框（离线横幅为既有边界提示例外）。

## 5. 页面形制

- 共享容器（`components/shell.css`）：`.uw-page`（滚动）→ `.uw-page-inner`（1080）／`.uw-page-inner-narrow`（760）；页头 `.uw-page-head`＋`.uw-page-title`（20/650）＋`.uw-page-sub`（13 tertiary）。
- 概览：hero 带（同屏唯一渐变面）＋快捷入口网格（3 列，面级 hover）＋账号与数据卡。
- 会话工作台：860px 阅读列单源（消息列与输入壳同读）；用户气泡实底靠右（圆角 14/14/4/14）；AI 裸排画布（无底无边无影）；思考/工具过程＝outlined 弱化小条；终态行弱化文字；输入壳容器底＋focus 双层环（边框主色＋4px soft 外圈）；轮末消耗行右对齐 12px tabular-nums。
- 工作空间＝空间管理详情面（入口＝侧栏空间行管理钮 `/workspace?space=`，不再是导航项）：双栏（左 300px 空间列表＋右详情，支持 ?space= 预选）；行选中双通道；详情面板＝容器底卡（文件夹绑定/记忆）。
- 认证页：双栏（左品牌面 44% 纸底＋淡极光＋印章水印标语；右表单面 320px 列）；主 CTA 44px 渐变主钮＋keylight；窄窗（<860px）收品牌面。
- 设置：外观段＝明度三选一（Segmented，radio 语义）＋皮肤预设卡（预览三色＋aria-pressed）；模型偏好与关于更新段堆叠；页面入口＝侧栏底部账户行行尾图标钮（2026-11-23 用户裁定）。

## 6. 字体、几何与动效

- 字体栈：系统栈（PingFang SC 优先）；等宽＝ui-monospace 族。字号阶梯 11/12/13/14/16/20/28；hero 档仅限统计数值与空态。
- 圆角单源：控件 6／面 10／窗口主卡与认证大控件 14／胶囊 999。
- 动效：120/180/280ms 三档＋两条 easing；`prefers-reduced-motion` 全归零；hover 只换背景色，不用 transform 浮动。
- 滚动条：细轨（8px）令牌取色、thumb 圆角胶囊、hover 加深；保留滚动功能。

## 7. 红线

- 设置面禁壁纸/拟态玻璃/自定义 CSS 注入入口（§11.1）；皮肤＝内置预设稀疏覆盖，不是用户样式注入。
- 全仓零 backdrop-filter（§1 例外件除外）；零色值字面量（组件层）。
- 对比度分角色：正文 ≥4.5；控件边界经底色差＋阴影多通道可辨，边框色不单独承担 3:1（2026-11-23 A-5 用户裁定改措辞——边框取值偏浅属有意为之，分区由表面递进承担）；皮肤覆盖不得破坏文字对比（文字不在白名单）。
- 主题/皮肤切换布局位移必须为 0；antd 轴与 CSS 轴同档（同一次 effect 落属性）。
- 渲染层禁导入 electron；窗口/平台能力经主进程与 preload 白名单。

## 8. 皮肤扩展流程

1. `theme/skins/<id>.css`：仅白名单键、两明度各一段选择器 `[data-uw-theme="<id>"][data-uw-brightness="…"]`。
2. `theme/skins.ts`：manifest 登记 `{id,name,seedPrimary,preview}`。
3. 主进程 `settings.ts` `SKIN_IDS` 登记 id（键域枚举真源 §11.1）。
4. 验收：对比度断言过、皮肤切换位移 0、设置页预览卡可见可选。

## 9. 验收判据（回指测试）

- 外观三 radio（浅色/深色/跟随系统）＋皮肤卡 aria-pressed；设置面负例（壁纸/玻璃/自定义 CSS 文案零命中）。
- `APPEARANCE_TOKEN_MATRIX` 三对 fg/bg 对比度 ≥4.5；dark/light algorithm 不同。
- 各页测试锚点（data-testid/精确文案/role）以 client.md 故事与现有组件测试为准，重设计不得破坏。