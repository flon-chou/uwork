"""统一测试栈（T01）：真实 server 启动/关闭、数据源注入与日志路径传递。

仅测试设施，不承担产品运行职责（计划 §5 T01）。库按用途隔离：
- Java IT：`uwork_cloud_it`（ItDatabase 自管表级清空＋Flyway 迁移链重放）；
- L1 跨端链：`uwork_e2e_l1`（本模块重置，可重复建）；
- 新跨端链：`uwork_e2e_foundation`；
- PoC/七天样本：`uwork_poc_<window_id>`（只创建/检查版本，不默认重置）。

结构真源＝云端 Flyway 迁移链（uwork-server/src/main/resources/db/migration，软件设计 §2.7.1）：
建结构一律经 `run_schema` 重放迁移，server 启动时的自动迁移对其为幂等空操作。

安全边界：库名白名单校验，测试默认路径只放行测试库，拒绝操作 `agentcore` 及一切
非测试库名；dev 库 `uwork` 禁止普通 reset，仅经 `cloud-commercial-reset` 双要素确认通道可达。
连接参数默认本机 MySQL（uwork/uwork），可经 UWORK_TEST_MYSQL_HOST/PORT/USER/PASSWORD 覆盖。
"""

from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

from tests.support.paths import REPO

_FORBIDDEN_EXACT = {"agentcore", "mysql", "information_schema"}
_ALLOWED_EXACT = {"uwork_cloud_it"}
_ALLOWED_PREFIXES = ("uwork_e2e_", "uwork_poc_")
_DEV_DATABASE = "uwork"
_DEV_CONFIRM_ENV = "UWORK_DEV_DB_CONFIRM"


def _check_db_name(name: str) -> str:
    if name in _FORBIDDEN_EXACT:
        raise ValueError(f"拒绝操作非测试数据库 {name!r}")
    if name == _DEV_DATABASE:
        # dev 库重建属销毁性操作（计划 T1：存量库一次性重建）：须环境变量显式点名确认
        if os.environ.get(_DEV_CONFIRM_ENV) == name:
            return name
        raise ValueError(
            f"拒绝操作 dev 库 {name!r}：重建会销毁本地数据，须显式确认"
            f"（{_DEV_CONFIRM_ENV}={name}）"
        )
    if name in _ALLOWED_EXACT or (
        name.startswith(_ALLOWED_PREFIXES) and len(name) > len(_ALLOWED_PREFIXES[0])
    ):
        return name
    raise ValueError(
        f"拒绝操作非测试数据库 {name!r}：白名单为 {_ALLOWED_EXACT} 或"
        f" {'/'.join(_ALLOWED_PREFIXES)}<suffix>"
    )


def _mysql_params() -> dict:
    return {
        "host": os.environ.get("UWORK_TEST_MYSQL_HOST", "127.0.0.1"),
        "port": int(os.environ.get("UWORK_TEST_MYSQL_PORT", "3306")),
        "user": os.environ.get("UWORK_TEST_MYSQL_USER", "uwork"),
        "password": os.environ.get("UWORK_TEST_MYSQL_PASSWORD", "uwork"),
    }


def _connect(database: str | None = None):
    import pymysql

    params = _mysql_params()
    if database is not None:
        params["database"] = _check_db_name(database)
    return pymysql.connect(**params)


def database_exists(name: str) -> bool:
    name = _check_db_name(name)
    with _connect() as conn:
        with conn.cursor() as cur:
            cur.execute("SHOW DATABASES LIKE %s", (name,))
            return cur.fetchone() is not None


def ensure_database(name: str) -> None:
    """创建测试库（已存在则不动；不重置数据）。"""
    name = _check_db_name(name)
    with _connect() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"CREATE DATABASE IF NOT EXISTS `{name}`"
                " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"
            )
        conn.commit()


def reset_database(name: str, target: str | None = None) -> None:
    """重建测试库 schema（仅白名单瞬时库；PoC 窗口库禁用）。

    表级 DROP（含 flyway_schema_history）＋Flyway 迁移链重放，不再 DROP DATABASE——
    库目录删除与 InnoDB 异步回收存在孤儿目录竞态（errno 3678，verify §7 登记风险、
    2026-11-21 审计 P1-1 实测复发）；与 ItDatabase.reset 同口径（FK 关闭逐表 DROP，
    迁移历史一并清掉后重放，语义等同净库）。隔离测试库显式授权 V5；dev 库禁止走此入口。
    """
    if name == _DEV_DATABASE:
        raise ValueError(
            f"拒绝清空 dev 库 {name!r}：普通 reset 会在 V5 守卫前删除全部表；"
            f"请改用 make cloud-commercial-reset CLOUD_DB={name}，"
            "并预先设置 UWORK_DEV_DB_CONFIRM 与 UWORK_COMMERCIAL_RESET_CONFIRM"
        )
    name = _check_db_name(name)
    if name.startswith("uwork_poc_"):
        raise ValueError(f"PoC 窗口库 {name!r} 全窗保留，不默认重置")
    ensure_database(name)
    with _connect(name) as conn:
        with conn.cursor() as cur:
            cur.execute("SET FOREIGN_KEY_CHECKS=0")
            cur.execute(
                "SELECT table_name, table_type FROM information_schema.tables"
                " WHERE table_schema = %s",
                (name,),
            )
            for table_name, table_type in cur.fetchall():
                keyword = "VIEW" if table_type == "VIEW" else "TABLE"
                cur.execute(f"DROP {keyword} IF EXISTS `{table_name}`")
            conn.commit()
    run_schema(
        name,
        target=target,
        commercial_reset_authorized=name != _DEV_DATABASE,
        model_level_reset_authorized=False,
    )


def run_schema(
    name: str,
    target: str | None = None,
    commercial_reset_authorized: bool = False,
    repair_failed: bool = False,
    model_level_reset_authorized: bool = False,
    price_legacy_reset_authorized: bool = False,
    price_time_band_holiday_drop_authorized: bool = False,
    legacy_pricing_snapshot_cleanup_authorized: bool = False,
    per_ktok_pricing_snapshot_cleanup_authorized: bool = False,
    concurrency_limit_drop_authorized: bool = False,
) -> None:
    """对库重放 Flyway 迁移链（结构唯一真源，软件设计 §2.7.1）。

    经 uwork-server 的 Maven wrapper 调 flyway-maven-plugin（与服务启动自动迁移同一迁移
    目录，连接参数复用 ``_mysql_params`` 口径、会话时区 UTC）；未应用的迁移被执行，已应用
    的校验和须一致。非空且无迁移历史的存量库会被拒（不开 baseline，须先重建）。
    V5 默认未授权；V22 默认未授权（存在升级前遗留默认思考档值时拒绝改写，需显式
    ``model_level_reset_authorized=True``，空库重建保持 False 即可）；V24 默认未授权
    （存在存量价格/旧价格表数据时拒绝清空与退役旧表，需显式
    ``price_legacy_reset_authorized=True``，空库重建保持 False 即可）；V25 默认未授权（忙闲时段表
    存在行时拒绝删列，需显式 ``price_time_band_holiday_drop_authorized=True``）；V26 默认未授权
    （存在旧格式运行态定价快照时拒绝清理，需显式
    ``legacy_pricing_snapshot_cleanup_authorized=True``）；V37 默认未授权（存在轮次或
    组织策略行时拒绝删列，需显式 ``concurrency_limit_drop_authorized=True``）；
    ``repair_failed`` 先清理失败迁移记录，再执行迁移（前次被守卫拒绝后重试须置 True）。
    """
    name = _check_db_name(name)
    params = _mysql_params()
    datasource_url = (
        f"jdbc:mysql://{params['host']}:{params['port']}/{name}"
        "?useSSL=false&allowPublicKeyRetrieval=true&connectionTimeZone=UTC"
        "&forceConnectionTimeZoneToSession=true"
        "&characterEncoding=UTF-8&connectionCollation=utf8mb4_unicode_ci"
    )
    actions = ["repair", "migrate"] if repair_failed else ["migrate"]
    for action in actions:
        command = [
            "./mvnw",
            "-q",
            f"org.flywaydb:flyway-maven-plugin:{action}",
            f"-Dflyway.url={datasource_url}",
            f"-Dflyway.user={params['user']}",
            f"-Dflyway.password={params['password']}",
            "-Dflyway.placeholders.commercial_reset_authorized="
            + str(commercial_reset_authorized).lower(),
            "-Dflyway.placeholders.model_level_reset_authorized="
            + str(model_level_reset_authorized).lower(),
            "-Dflyway.placeholders.price_legacy_reset_authorized="
            + str(price_legacy_reset_authorized).lower(),
            "-Dflyway.placeholders.price_time_band_holiday_drop_authorized="
            + str(price_time_band_holiday_drop_authorized).lower(),
            "-Dflyway.placeholders.legacy_pricing_snapshot_cleanup_authorized="
            + str(legacy_pricing_snapshot_cleanup_authorized).lower(),
            "-Dflyway.placeholders.per_ktok_pricing_snapshot_cleanup_authorized="
            + str(per_ktok_pricing_snapshot_cleanup_authorized).lower(),
            "-Dflyway.placeholders.concurrency_limit_drop_authorized="
            + str(concurrency_limit_drop_authorized).lower(),
        ]
        if target is not None:
            command.append(f"-Dflyway.target={target}")
        result = subprocess.run(
            command,
            cwd=REPO / "uwork-server",
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0:
            raise RuntimeError(
                f"Flyway {action} 失败（库 {name}，退出码 {result.returncode}）：\n"
                f"{result.stdout}\n{result.stderr}"
            )


def mysql_exec(database: str, sql: str, params: tuple | None = None) -> None:
    """对指定测试库执行写语句；首个写入前核对实际连接库（防串库）。"""
    with _connect(database) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT DATABASE()")
            actual = cur.fetchone()[0]
            if actual != database:
                raise AssertionError(f"串库防护：期望 {database}，实际 {actual}")
            cur.execute(sql, params)
        conn.commit()


def mysql_query(database: str, sql: str, params: tuple | None = None):
    """对指定测试库执行只读查询，返回首行首列。"""
    with _connect(database) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT DATABASE()")
            actual = cur.fetchone()[0]
            if actual != database:
                raise AssertionError(f"串库防护：期望 {database}，实际 {actual}")
            cur.execute(sql, params)
            row = cur.fetchone()
            return None if row is None else row[0]


# 首个运营账号种子（uwork-server 的 V3__seed_bootstrap_admin.sql；口令明文登记于软件设计
# §7.10「部署与初始化」）：净库开箱可经运营登录端点登录
SEED_OPS_EMAIL = "super@uwork.io"
SEED_OPS_PASSWORD = "UWork@2026"


def ops_login(server_base: str) -> str:
    """首个运营账号经运营登录端点登录，返回 Authorization 头值（含 ``Bearer ``）。

    管理端只认 admin 会话域（软件设计 §7.10）：公共登录取得的令牌打管理端即 401，
    跨端链需要运营身份时一律经本函数取令牌（不再注册后直接改库提权）。
    """
    import httpx

    response = httpx.post(
        f"{server_base}/api/v1/admin/auth/login",
        json={"email": SEED_OPS_EMAIL, "password": SEED_OPS_PASSWORD},
        trust_env=False,
        timeout=30,
    )
    assert response.status_code == 200, response.text
    return f"Bearer {response.json()['access_token']}"


def wait_http(url: str, timeout_s: int) -> None:
    import httpx

    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            if httpx.get(url, trust_env=False, timeout=2).status_code < 500:
                return
        except Exception:
            pass
        time.sleep(1)
    raise AssertionError(f"服务 {timeout_s}s 内未就绪：{url}")


def start_server(
    database: str,
    port: int,
    server_log: Path,
    extra_args: list[str] | None = None,
) -> subprocess.Popen:
    """起真实 uwork-server（dev profile＋显式注入隔离数据源）。

    数据源经命令行覆盖 dev 默认库（uwork），确保测试只写隔离库；server 启动时
    Flyway 自动迁移（迁移目录为唯一结构真源，对已重放迁移的库为幂等空操作）；
    forceConnectionTimeZoneToSession=true 与 test 配置同款（verify §5 纪律：
    缺该参数会话时区不一致致 IT 失败）；日志路径由调用方传入。
    """
    database = _check_db_name(database)
    ensure_database(database)
    mysql_params = _mysql_params()
    datasource_url = (
        f"jdbc:mysql://{mysql_params['host']}:{mysql_params['port']}/{database}"
        "?useSSL=false&allowPublicKeyRetrieval=true&connectionTimeZone=UTC"
        "&forceConnectionTimeZoneToSession=true"
        "&characterEncoding=UTF-8&connectionCollation=utf8mb4_unicode_ci"
    )
    arguments = [
        f"--server.port={port}",
        f"--spring.datasource.url={datasource_url}",
        f"--spring.datasource.username={mysql_params['user']}",
        f"--spring.datasource.password={mysql_params['password']}",
    ]
    if extra_args:
        arguments.extend(extra_args)
    server = subprocess.Popen(
        [
            "mvn",
            "-q",
            "spring-boot:run",
            "-Dspring-boot.run.profiles=dev",
            "-Dspring-boot.run.arguments=" + " ".join(arguments),
        ],
        cwd=REPO / "uwork-server",
        stdout=open(server_log, "w"),
        stderr=subprocess.STDOUT,
    )
    wait_http(f"http://127.0.0.1:{port}/healthz", 150)
    return server


def stop_server(server: subprocess.Popen) -> None:
    server.terminate()
    try:
        server.wait(timeout=30)
    except subprocess.TimeoutExpired:
        server.kill()
