package com.uwork.server.common;

/** 错误码常量登记处（唯一登记点；新增须先登记软件设计正文再实现，出处注明章节）。 */
public final class ApiError {

    public static final String INTERNAL_ERROR = "INTERNAL_ERROR"; // 软件设计 §7.8（阶段 0 既有）
    public static final String AUTH_METHOD_DISABLED = "AUTH_METHOD_DISABLED"; // §7.8
    public static final String REGISTRATION_CLOSED = "REGISTRATION_CLOSED"; // §7.8
    public static final String REGISTRATION_DOMAIN_BLOCKED = "REGISTRATION_DOMAIN_BLOCKED"; // §7.8
    public static final String ACCOUNT_EMAIL_TAKEN = "ACCOUNT_EMAIL_TAKEN"; // §7.8
    public static final String VERIFICATION_CODE_INVALID = "VERIFICATION_CODE_INVALID"; // §7.8（2026-11-18 审核轮）
    public static final String VERIFICATION_CODE_RATE_LIMITED = "VERIFICATION_CODE_RATE_LIMITED"; // §7.8（2026-11-18 审核轮）
    public static final String WEAK_PASSWORD = "WEAK_PASSWORD"; // §7.8（2026-11-18 审核轮）
    public static final String AUTH_INVALID_CREDENTIALS = "AUTH_INVALID_CREDENTIALS"; // §7.8（2026-11-18 审核轮）
    public static final String AUTH_LOCKED = "AUTH_LOCKED"; // §7.8（2026-11-18 审核轮）
    public static final String AUTH_RESET_TOKEN_INVALID = "AUTH_RESET_TOKEN_INVALID"; // §7.8（2026-11-18 审核轮）
    public static final String EMAIL_SEND_FAILED = "EMAIL_SEND_FAILED"; // §7.13

    // 计费域（软件设计 §5.6 协议登记）
    public static final String BILLING_SUBJECT_SUSPENDED = "BILLING_SUBJECT_SUSPENDED"; // §5.6
    public static final String BILLING_INSUFFICIENT_CREDIT = "BILLING_INSUFFICIENT_CREDIT"; // §5.6
    public static final String BILLING_QUOTA_EXCEEDED = "BILLING_QUOTA_EXCEEDED"; // §5.6
    public static final String BILLING_PRECHECK_REQUIRED = "BILLING_PRECHECK_REQUIRED"; // §5.6
    public static final String BILLING_ROUND_INVALID = "BILLING_ROUND_INVALID"; // §5.6
    public static final String BILLING_CALL_CONFLICT = "BILLING_CALL_CONFLICT"; // §5.6
    public static final String USAGE_UNPAIRED = "USAGE_UNPAIRED"; // §5.6（仅对账告警）

    // 网关域（软件设计 §6.9 登记）
    public static final String GATEWAY_TOKEN_INVALID = "GATEWAY_TOKEN_INVALID"; // §6.9
    public static final String GATEWAY_MODEL_NOT_FOUND = "GATEWAY_MODEL_NOT_FOUND"; // §6.9
    public static final String GATEWAY_CHANNEL_UNAVAILABLE = "GATEWAY_CHANNEL_UNAVAILABLE"; // §6.9
    public static final String GATEWAY_PARAM_REJECTED = "GATEWAY_PARAM_REJECTED"; // §6.9
    public static final String GATEWAY_UPSTREAM_REJECTED = "GATEWAY_UPSTREAM_REJECTED"; // §6.9（2026-11-28）
    public static final String BILLING_CALL_REPLAYED = "BILLING_CALL_REPLAYED"; // §6.9（2026-11-28 重放契约）

    // 阶段 3 裁定登记（2026-11-20）
    public static final String ADMIN_FORBIDDEN = "ADMIN_FORBIDDEN"; // §7.8（Q-2：非 operator 访问 /api/v1/admin/**）
    public static final String AUDIT_CHAIN_BROKEN = "AUDIT_CHAIN_BROKEN"; // §2.6.1（Q-2：端侧链断链批次拒绝）

    // 制品目录域（§3.17，2026-11-20 阶段 3 裁定登记；第三方来源/幂等/图标键 2026-12-01 能力市场整改登记）
    public static final String CAPABILITY_MANIFEST_MISSING = "CAPABILITY_MANIFEST_MISSING"; // §3.17（制品缺 capability.json）
    public static final String CAPABILITY_MANIFEST_INVALID = "CAPABILITY_MANIFEST_INVALID"; // §3.17（capability.json 字段非法或入口文件缺失）
    public static final String CAPABILITY_SYMLINK_FOUND = "CAPABILITY_SYMLINK_FOUND"; // §3.17（§3.6/HAZARD-11）
    public static final String CAPABILITY_VERSION_EXISTS = "CAPABILITY_VERSION_EXISTS"; // §3.17（HAZARD-05）
    public static final String CAPABILITY_NOT_FOUND = "CAPABILITY_NOT_FOUND"; // §3.17
    public static final String CAPABILITY_ICON_KEY_INVALID = "CAPABILITY_ICON_KEY_INVALID"; // §3.17（图标键不在本地注册表）
    public static final String CAPABILITY_ICON_UPLOAD_INVALID = "CAPABILITY_ICON_UPLOAD_INVALID"; // §3.17（图标类型/尺寸/体积非法，400；2026-12-02 登记）
    public static final String CAPABILITY_DELETE_STATE_INVALID = "CAPABILITY_DELETE_STATE_INVALID"; // §3.17（能力含已发布版本未下架即删，409；2026-12-02 登记）
    public static final String CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE = "CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE"; // §3.17（第三方来源不可用）
    public static final String CAPABILITY_EXTERNAL_ITEM_NOT_FOUND = "CAPABILITY_EXTERNAL_ITEM_NOT_FOUND"; // §3.17（第三方条目不存在）
    public static final String CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED = "CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED"; // §3.17（条目缺可导入连接配置或形态不受支持）
    public static final String CAPABILITY_EXTERNAL_DUPLICATE = "CAPABILITY_EXTERNAL_DUPLICATE"; // §3.17（来源条目或名称已存在）
    public static final String CAPABILITY_EXTERNAL_IMPORT_FAILED = "CAPABILITY_EXTERNAL_IMPORT_FAILED"; // §3.17（单项导入失败，detail 给脱敏原因）
    public static final String CAPABILITY_CONNECTOR_CONFIG_INVALID = "CAPABILITY_CONNECTOR_CONFIG_INVALID"; // §3.17（连接器非敏感配置非法）
    public static final String CAPABILITY_IDEMPOTENCY_CONFLICT = "CAPABILITY_IDEMPOTENCY_CONFLICT"; // §3.17（同一幂等键对应不同请求哈希）
    public static final String CAPABILITY_IMPORT_IN_PROGRESS = "CAPABILITY_IMPORT_IN_PROGRESS"; // §3.17（同一幂等请求仍在处理中）
    public static final String CAPABILITY_CATEGORY_INVALID = "CAPABILITY_CATEGORY_INVALID"; // §3.17（分类非法：多选/不存在/未发布/appliesTo 不覆盖，存量持有豁免；2026-12-02）
    public static final String CAPABILITY_STAGING_NOT_FOUND = "CAPABILITY_STAGING_NOT_FOUND"; // §3.17（插件暂存制品不存在或已消费；2026-12-02）
    public static final String CAPABILITY_DRAFT_NOT_FOUND = "CAPABILITY_DRAFT_NOT_FOUND"; // §3.17（技能草稿工作区不存在；2026-12-02）
    public static final String CAPABILITY_DRAFT_PATH_INVALID = "CAPABILITY_DRAFT_PATH_INVALID"; // §3.17（草稿文件路径越界或扩展名不在白名单）
    public static final String CAPABILITY_DRAFT_STATE_INVALID = "CAPABILITY_DRAFT_STATE_INVALID"; // §3.17（草稿态不符：published 未 revert 即编辑/非草稿即发布）
    public static final String CAPABILITY_SKILL_MD_INVALID = "CAPABILITY_SKILL_MD_INVALID"; // §3.17（SKILL.md 缺 frontmatter 或 name 非法）
    public static final String CAPABILITY_ARTIFACT_MISSING = "CAPABILITY_ARTIFACT_MISSING"; // §3.17（制品对象缺失或不可读，500；2026-12-05）

    // 专家域（§4.9；EXPERT_NOT_FOUND/EXPERT_DEFINITION_CONFLICT 为既有登记，EXPERT_RATE_LIMITED 为 2026-11-20 Q-2 裁定登记）
    public static final String EXPERT_NOT_FOUND = "EXPERT_NOT_FOUND"; // §4.9
    public static final String EXPERT_DEFINITION_CONFLICT = "EXPERT_DEFINITION_CONFLICT"; // §4.9（本地版本高于云端）
    public static final String EXPERT_RATE_LIMITED = "EXPERT_RATE_LIMITED"; // §4.9（detail 频控超限，Q-2）

    // 模型商业化域（软件设计 §5.3/§6.9，2026-11-25 重构登记）
    public static final String PLAN_CONFIG_CHANGED = "PLAN_CONFIG_CHANGED"; // §5.3（套餐配置版本已变化，409）
    public static final String MODEL_NOT_READY = "MODEL_NOT_READY"; // §6.9（模型未上架或缺就绪条件，409）
    public static final String MODEL_DEFAULTS_VERSION_CONFLICT = "MODEL_DEFAULTS_VERSION_CONFLICT"; // §6.9（默认模型配置并发写入版本冲突，409）
    public static final String EXCHANGE_RATIO_UNSET = "EXCHANGE_RATIO_UNSET"; // §6.9（平台兑换比例未设置：发布平台价或创建/编辑非体验套餐被拒，409）

    // 登录配置域（§7.8，2026-11-20 阶段 3 Q-2 裁定登记）
    public static final String AUTH_CONSTANT_REQUIRED = "AUTH_CONSTANT_REQUIRED"; // §7.8（常量项配置为关被拒，§7.2.3）

    // 对账管理面（§5.5.3，2026-11-20 阶段 3 Q-2 裁定登记）
    public static final String ADJUSTMENT_INVALID = "ADJUSTMENT_INVALID"; // §5.5.3（非正向/主体不存在的调整拒绝）

    // 底座整改（§7.8，2026-11-20 T01 登记；先登记后实现，各任务按需启用）
    public static final String BILLING_CONCURRENCY_LIMIT = "BILLING_CONCURRENCY_LIMIT"; // §7.8（顶层执行并发准入超限，429）
    public static final String ORG_ENTITLEMENT_NOT_READY = "ORG_ENTITLEMENT_NOT_READY"; // §7.8（组织执行资格未就绪，409）
    public static final String AUDIT_PAYLOAD_INVALID = "AUDIT_PAYLOAD_INVALID"; // §7.8（审计载荷白名单/结构校验失败，400）
    public static final String HUMAN_VERIFICATION_REQUIRED = "HUMAN_VERIFICATION_REQUIRED"; // §7.8（人机验证缺失/失败，400）
    public static final String HUMAN_VERIFICATION_UNAVAILABLE = "HUMAN_VERIFICATION_UNAVAILABLE"; // §7.8（人机验证服务不可达/未就绪，503）
    public static final String PUBLISH_STATE_CONFLICT = "PUBLISH_STATE_CONFLICT"; // §7.8（发布/退役预期状态 CAS 冲突，409）
    public static final String DEVICE_REVOKED = "DEVICE_REVOKED"; // §7.14（吊销设备不复活：同指纹注册拒绝，409；2026-11-20 T03 登记）

    // 阶段 4 组织域（2026-11-22 Q-2 裁定登记；新增码与既有登记复用码随本批统一落码，语义出处见注释）
    public static final String ORG_ACCESS_DENIED = "ORG_ACCESS_DENIED"; // §7.8（组织端点鉴权统一拒绝：非本组织成员/成员非 active/无 owner/admin 管理角色）
    public static final String ORG_NOT_FOUND = "ORG_NOT_FOUND"; // §7.8（组织寻址无命中）
    public static final String ORG_MEMBER_NOT_FOUND = "ORG_MEMBER_NOT_FOUND"; // §7.8（目标成员不存在或不属本组织）
    public static final String ORG_NAME_INVALID = "ORG_NAME_INVALID"; // §7.4.7（组织名称长度/字符集校验失败）
    public static final String INVITATION_NOT_FOUND = "INVITATION_NOT_FOUND"; // §7.4.5（邀请 token/ID 寻址无命中）
    public static final String ORG_SEAT_FULL = "ORG_SEAT_FULL"; // §7.4.5（席位已满，提示扩容；既有登记随 Q-2 落码）
    public static final String INVITATION_EMAIL_MISMATCH = "INVITATION_EMAIL_MISMATCH"; // §7.4.3（已登录账号邮箱≠被邀邮箱）
    public static final String INVITATION_EXPIRED = "INVITATION_EXPIRED"; // §7.4.4（邀请 72h 到期）
    public static final String ACCOUNT_ALREADY_IN_ORGANIZATION = "ACCOUNT_ALREADY_IN_ORGANIZATION"; // §7.4.7（单归属：已占用账号建团首购/接受第二组织邀请）
    public static final String ORG_OWNER_TRANSFER_REQUIRED = "ORG_OWNER_TRANSFER_REQUIRED"; // §7.12（owner 变更须走转让流程）
    public static final String ORG_ROLE_SELF_CHANGE_FORBIDDEN = "ORG_ROLE_SELF_CHANGE_FORBIDDEN"; // §7.12（角色变更操作者=目标）
    public static final String ORG_LAST_ADMIN_REQUIRED = "ORG_LAST_ADMIN_REQUIRED"; // §7.12（变更将致组织无在任 owner/admin）
    public static final String ORG_SEAT_REDUCE_BLOCKED = "ORG_SEAT_REDUCE_BLOCKED"; // §7.11（席位缩减低于 active 成员+pending 邀请占用）
    public static final String ORG_POLICY_INVALID = "ORG_POLICY_INVALID"; // §5.3（组织策略载荷校验失败）
    public static final String ORG_QUOTA_INVALID = "ORG_QUOTA_INVALID"; // §5.9（成员额度载荷非法/降额低于已用）

    // 阶段 4 空间与订单支付域（2026-11-22 Q-2 裁定登记）
    public static final String ORG_SPACE_NAME_TAKEN = "ORG_SPACE_NAME_TAKEN"; // §8.8（同组织 active 空间名重复）
    public static final String ORDER_INVALID_STATE = "ORDER_INVALID_STATE"; // §5.12（订单状态非法转换）
    public static final String ORG_SUBSCRIPTION_NOT_FOUND = "ORG_SUBSCRIPTION_NOT_FOUND"; // §5.3（组织无任何订阅行，存续态恢复入口；2026-11-22 整改登记）
    public static final String PAYMENT_CALLBACK_INVALID = "PAYMENT_CALLBACK_INVALID"; // §5.12（支付回调验签失败/重放）
    public static final String PAYMENT_CHANNEL_UNAVAILABLE = "PAYMENT_CHANNEL_UNAVAILABLE"; // §5.12（支付渠道不可用/超时明确失败）
    public static final String SUBSCRIPTION_REVISION_CONFLICT = "SUBSCRIPTION_REVISION_CONFLICT"; // §5.12（订阅陈旧版本/预期空位不符；既有登记随 Q-2 落码）
    public static final String ORDER_REQUEST_CONFLICT = "ORDER_REQUEST_CONFLICT"; // §5.12（同 business_key 不同下单参数/资料快照；既有登记随 Q-2 落码）

    // 阶段 5 个人计费与诊断域（2026-11-23 Q-1/Q-5 裁定登记）
    public static final String SUBSCRIPTION_NOT_FOUND = "SUBSCRIPTION_NOT_FOUND"; // §5.3（个人订阅空态：无任何订阅行 404，沿 ORG_SUBSCRIPTION_NOT_FOUND 先例）
    public static final String DIAGNOSTIC_EVENT_INVALID = "DIAGNOSTIC_EVENT_INVALID"; // §9.5（诊断上送载荷白名单/结构校验失败，整批拒绝，400）

    // 阶段 5 账号级偏好端点（2026-11-23 T-c01 登记；§9.10/§3.11.1）
    public static final String PREFERENCE_INVALID = "PREFERENCE_INVALID"; // §9.10/§3.11.1（偏好 PUT 载荷非法，400；两端点共用）
    public static final String CAPABILITY_POLICY_DENIED = "CAPABILITY_POLICY_DENIED"; // §3.11.1（组织策略外能力启用拒，403；三层拒绝第①层，扩展成员 rejected_capability_ids）

    // 运营账号管理（§7.8/§7.10，2026-11-23 运营端双入口计划 T3/T4 落码；自我保护两码为 2026-11-07 既有登记）
    public static final String ACCOUNT_NOT_FOUND = "ACCOUNT_NOT_FOUND"; // §7.8（运营账号管理寻址无命中或目标已注销，404）
    public static final String OPERATOR_SELF_REVOCATION_FORBIDDEN = "OPERATOR_SELF_REVOCATION_FORBIDDEN"; // §7.8（回收自身运营角色，403）
    public static final String LAST_OPERATOR_PROTECTED = "LAST_OPERATOR_PROTECTED"; // §7.8（停用/回收将致无在任运营账号，403）

    private ApiError() {}
}
