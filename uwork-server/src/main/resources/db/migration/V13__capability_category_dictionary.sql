-- V13 能力分类字典（软件设计 §2.7.1 目标镜像、§3.17 校验口径，2026-12-02 登记）。
-- 平台级可维护字典（非枚举非树形）；applies_to 为 kind 闭集 ["plugin","skill","connector"] 的子集。
-- 分类单选（size≤1，空＝未分类）；新选 code 须存在＋published＋applies_to 覆盖 kind；
-- 存量已持有 code 豁免（字典下架不锁死存量）。维护面 code 不可改、逻辑下架不硬删。
-- business_capability.category_code 存单值；requires_credential 由上传扫描解析包内 connector.json
-- 的 env_key_refs/headers_key_refs 非空置 1（「需授权」标签唯一后端支撑，仅连接器）。

CREATE TABLE business_capability_category (
  code VARCHAR(32) PRIMARY KEY,
  label VARCHAR(64) NOT NULL,
  description VARCHAR(255),
  applies_to JSON NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL CHECK (status IN ('published','unpublished')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

ALTER TABLE business_capability ADD COLUMN category_code VARCHAR(32) NULL AFTER summary;
ALTER TABLE business_capability ADD COLUMN requires_credential TINYINT(1) NOT NULL DEFAULT 0 AFTER category_code;

-- 种子 15 项（code/label/applies_to 照 AC V103；applies_to 落小写 kind，与 business_capability.kind 同口径）：
-- 12 类覆盖插件/技能/连接器三类；game-spatial 仅 plugin+skill；industry-consultant/world-wise 仅 skill+connector。
INSERT INTO business_capability_category (code, label, description, applies_to, sort_order, status) VALUES
 ('product-design','产品设计','skill=设计方法论；connector=Figma/蓝湖等设计工具','["plugin","skill","connector"]',1,'published'),
 ('engineering','技术工程','skill=编码/架构方法；connector=CI/代码托管/数据库','["plugin","skill","connector"]',2,'published'),
 ('game-spatial','游戏空间','游戏/VR/AR/空间计算；connector 极少暂不开放','["plugin","skill"]',3,'published'),
 ('data-ai','数据智能','skill=分析/ML 方法；connector=BI/数仓/向量库','["plugin","skill","connector"]',4,'published'),
 ('marketing-growth','营销增长','skill=增长/SEO 方法；connector=广告/CRM 营销 API','["plugin","skill","connector"]',5,'published'),
 ('content-creative','内容创作','skill=写作/视频方法；connector=媒体/素材库 API','["plugin","skill","connector"]',6,'published'),
 ('sales-commerce','销售商务','skill=销售/电商运营；connector=电商/订单/CRM','["plugin","skill","connector"]',7,'published'),
 ('finance-investment','金融投资','skill=财务/风控方法；connector=行情/支付/财务系统','["plugin","skill","connector"]',8,'published'),
 ('operations-hr','运营人力','skill=运营/HR 方法；connector=HR/OA/行政系统','["plugin","skill","connector"]',9,'published'),
 ('project-quality','项目质量','skill=PM/QA 方法；connector=TAPD/Jira/测试平台','["plugin","skill","connector"]',10,'published'),
 ('security-compliance','法务安全','skill=合规/审计方法；connector=风控/合同/安全服务','["plugin","skill","connector"]',11,'published'),
 ('industry-consultant','行业顾问','行业咨询/供应链/专业服务；plugin 暂不开放','["skill","connector"]',12,'published'),
 ('world-wise','全球发展','跨境/国际化/海外洞察；connector=跨境贸易/物流 API','["skill","connector"]',13,'published'),
 ('education','教育学习','skill=课程/学术方法；connector=LMS/教务系统','["plugin","skill","connector"]',14,'published'),
 ('other','其他','兜底真实可选类别（不等于未分类空值）','["plugin","skill","connector"]',15,'published');