# Python 编码规约（uwork-client/backend · 本地内核）

> 铁律入口见根 AGENTS.md；本文件是内核栈细则。登记真源：software-design/（§号经登记索引定位）。

## 环境与依赖

- Python 3.12，uv 管理（`uv run` 即建即用）；AgentScope 严格钉版 `2.0.12`（extras：service/storage-sql/vdb-qdrant/memory-reme/rag/tools），升级须走调研轮并核对哨兵。
- 新增依赖先评估官方承载：官方已有机制直接装配，不自研平行实现（ADR-018/019/020/021）。

## 风格与静态门

- ruff：行宽 100，规则 E/F/I/UP/B，target py312；mypy strict，范围＝`uwork_kernel` 包。
- 单文件 ≤400 行（GUARDRAIL-16 预算门，生成物 `__init__.py`/`runtime_paths.py` 不计）；**已顶格时先拆模块再新增代码**，不靠放宽门禁。
- `from __future__ import annotations` 统一；类型注解完整，禁 `Any` 逃逸。

## 错误与日志

- 域产品错误统一 `CodeMessageError`（code＋message＋可选 extra）基类，经 `error_to_http` 映射 HTTP；错误码**先登记 software-design 再使用**，未登记码映射 400。
- 日志 `logging.getLogger("uwork_kernel.<module>")`；凭证、密钥、会话正文不进日志（隐私上限 REQ-QUALITY-04）；前端收敛展示时后端补 DEBUG 日志留痕。
- fail-closed 只限执行边界（run/装配/验签），非执行读路径不全局抛错；回合级错误不升级为页面错误。

## 官方边界

- 禁导入 `agentscope.*._*` 私有模块、禁 monkeypatch（GUARDRAIL-14/17 扫描）。
- `tests/test_sentinel.py` 锁官方符号面；改动涉及官方能力调用时必跑。
- 官方公开面不够时先查钉版源码核实，再论证薄自研；不凭记忆断言官方能力存在或缺失。

## 测试与异步

- pytest＋pytest-asyncio（asyncio_mode=auto）；测试直调真实接口/真实库，不手搓平行 mock 契约（ADR-022）。
- 行为变更红测先行；进程内注册表/异步胶水不默认写测试（准入由用户把门）。