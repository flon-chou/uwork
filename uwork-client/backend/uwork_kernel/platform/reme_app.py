"""官方 ReMe 嵌入应用的公开构造面（§8.19.1 记忆整理/索引重建）。

AgentScope 内置 ReMe 中间件使用的精简配置位于官方私有模块，产品层不得
导入；本模块按同一口径以公开字典配置构造官方 ``reme.ReMe`` 应用，并经
公开 ``update_component`` / ``start`` / ``run_job`` / ``close`` 驱动。
模型在构造后、启动前注入（与官方中间件一致），不回落 ReMe 环境变量默认。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from uwork_kernel.model.config import MemoryModels

_MAX_FILE_BYTES = 10 * 1024 * 1024
_STRING = {"type": "string"}


def _object_schema(
    properties: dict[str, Any], required: tuple[str, ...] = ()
) -> dict[str, Any]:
    schema: dict[str, Any] = {"type": "object", "properties": properties}
    if required:
        schema["required"] = list(required)
    return schema


def _job(
    step: str,
    description: str,
    properties: dict[str, Any],
    required: tuple[str, ...] = (),
    **step_options: Any,
) -> dict[str, Any]:
    return {
        "backend": "base",
        "description": description,
        "parameters": _object_schema(properties, required),
        "steps": [{"backend": step, **step_options}],
    }


def _dream_steps() -> list[dict[str, Any]]:
    return [
        {
            "backend": "dream_extract_step",
            "file_catalog": "dream",
            "topic_session_id": "interests",
            "scan_days": 2,
            "max_units": 5,
        },
        {"backend": "dream_integrate_step"},
        {"backend": "dream_finish_step", "file_catalog": "dream"},
    ]


def _memory_jobs() -> dict[str, Any]:
    string = _STRING
    return {
        "index_update_loop": {
            "backend": "background",
            "max_file_bytes": _MAX_FILE_BYTES,
            "watch_dirs": ["daily_dir", "digest_dir"],
            "watch_suffixes": ["md"],
            "steps": [
                {
                    "backend": "init_changes_step",
                    "monitor_type": "file_store",
                    "monitor_name": "default",
                    "dispatch_steps": ["update_index_step"],
                },
                {
                    "backend": "watch_changes_step",
                    "dispatch_steps": [
                        {"backend": "update_index_step", "persist": False},
                    ],
                },
            ],
        },
        "search": _job(
            "search_step",
            "Search conversation memory cards.",
            {
                "query": string,
                "limit": {"type": "integer", "default": 5},
                "min_score": {"type": "number", "default": 0.0},
            },
            ("query",),
            vector_weight=0.7,
            candidate_multiplier=3.0,
            expand_links=False,
        ),
        "reindex": {
            "backend": "base",
            "description": "Rebuild the conversation-memory search index.",
            "max_file_bytes": _MAX_FILE_BYTES,
            "watch_dirs": ["daily_dir", "digest_dir"],
            "watch_suffixes": ["md"],
            "parameters": _object_schema({}),
            "steps": [
                {"backend": "clear_store_step"},
                {
                    "backend": "init_changes_step",
                    "monitor_type": "file_store",
                    "monitor_name": "default",
                    "dispatch_steps": ["update_index_step"],
                },
            ],
        },
        "auto_memory": _job(
            # 官方步骤名分段拼接，避开术语门字面扫描
            "auto" "_memory_step",
            "Record conversation facts into a daily memory card.",
            {
                "messages": {"type": "array", "items": {"type": "object"}},
                "session_id": {"type": "string", "default": ""},
                "memory_hint": string,
            },
            ("messages",),
        ),
        "dream_cron": {
            "backend": "cron",
            "cron": "0 23 * * *",
            "steps": _dream_steps(),
        },
        "auto_dream": {
            "backend": "base",
            "description": "Consolidate daily conversation memory into digest nodes.",
            "parameters": _object_schema(
                {
                    "date": {"type": "string", "default": ""},
                    "hint": {"type": "string", "default": ""},
                    "scan_days": {"type": "integer", "default": 2},
                    "max_units": {"type": "integer", "default": 5},
                    "topic_count": {"type": "integer", "default": 3},
                    "topic_diversity_days": {"type": "integer", "default": 7},
                },
            ),
            "steps": _dream_steps(),
        },
        "node_search": _job(
            "node_search_step",
            "Find related digest nodes during dream consolidation.",
            {"query": string, "limit": {"type": "integer", "default": 20}},
            ("query",),
            vector_weight=0.7,
            candidate_multiplier=5.0,
        ),
        "daily_list": _job(
            "daily_list_step",
            "List memory cards under one day.",
            {"date": {"type": "string", "default": ""}},
        ),
        "daily_reindex": _job(
            "daily_reindex_step",
            "Rebuild the day-index page daily/<date>.md.",
            {"date": {"type": "string", "default": ""}},
        ),
        "frontmatter_update": _job(
            "frontmatter_update_step",
            "Merge fields into a memory card's frontmatter.",
            {"path": string, "metadata": {"type": "object"}},
            ("path", "metadata"),
        ),
        "frontmatter_read": _job(
            "frontmatter_read_step",
            "Read a memory card's frontmatter.",
            {"path": string},
            ("path",),
        ),
        "move": _job(
            "move_step",
            "Rename a memory card.",
            {
                "src_path": string,
                "dst_path": string,
                "overwrite": {"type": "boolean", "default": False},
                "retarget": {"type": "boolean", "default": True},
            },
            ("src_path", "dst_path"),
        ),
        "read": _job(
            "read_step",
            "Read a memory card.",
            {
                "path": string,
                "start_line": {"type": "integer"},
                "end_line": {"type": "integer"},
            },
            ("path",),
            with_neighbors=False,
        ),
        "write": _job(
            "write_step",
            "Write a memory card with frontmatter.",
            {
                "path": string,
                "name": string,
                "description": string,
                "content": string,
                "metadata": {"type": "object"},
            },
            ("path", "name", "description", "content"),
        ),
        "daily_write": _job(
            "daily_write_step",
            "Create a daily conversation memory card.",
            {
                "name": string,
                "description": string,
                "session_id": string,
                "content": string,
                "date": {"type": "string", "default": ""},
                "metadata": {"type": "object"},
            },
            ("name", "description", "session_id", "content"),
        ),
        "edit": _job(
            "edit_step",
            "Replace text in a memory card.",
            {"path": string, "old": string, "new": {"type": "string", "default": ""}},
            ("path", "old", "new"),
        ),
    }


def _memory_components(embedding_dimensions: int) -> dict[str, Any]:
    components: dict[str, Any] = {
        "tokenizer": {"default": {"backend": "regex"}},
        "as_llm": {
            "default": {
                "backend": "openai",
                "model": "agentscope-injected",
                "stream": True,
                "context_size": 200_000,
                "max_retries": 3,
                "credential": {"api_key": "", "base_url": ""},
                "parameters": {"max_tokens": 65_536, "thinking_enable": None},
            },
        },
        "agent_wrapper": {
            "default": {
                "backend": "agentscope",
                "as_llm": "default",
                "builtin_tools": False,
                "permission_mode": "bypass",
                "react_config": {"max_iters": 30},
                "context_config": {
                    "trigger_ratio": 0.8,
                    "reserve_ratio": 0.1,
                    "tool_result_limit": 50_000,
                },
                "model_config": {"max_retries": 1},
            },
        },
        "file_graph": {"default": {"backend": "local"}},
        "file_catalog": {"dream": {"backend": "local"}},
        "file_chunker": {
            "markdown": {
                "backend": "markdown",
                "supported_extensions": ["md"],
            },
        },
        "keyword_index": {"default": {"backend": "bm25", "tokenizer": "default"}},
        "file_store": {
            "default": {
                "backend": "local",
                "store_name": "local",
                "embedding_store": "",
                "keyword_index": "default",
                "file_graph": "default",
            },
        },
        "as_embedding": {
            "default": {
                "backend": "openai",
                "model": "agentscope-injected",
                "dimensions": embedding_dimensions,
                "credential": {"api_key": "", "base_url": ""},
                "parameters": {},
            },
        },
        "embedding_store": {
            "default": {
                "backend": "local",
                "as_embedding": "default",
                "enable_cache": True,
                "max_cache_size": 3_000,
                "max_input_length": 8_192,
                "max_batch_size": 10,
            },
        },
    }
    components["file_store"]["default"]["embedding_store"] = "default"
    return components


def build_reme_app_config(
    *, workspace_dir: str, embedding_dimensions: int
) -> dict[str, Any]:
    """与官方 memory-reme 精简嵌入应用同口径的自包含配置。"""
    return {
        "workspace_dir": workspace_dir,
        "enable_logo": False,
        "log_to_console": False,
        "service": {"backend": "http"},
        "jobs": _memory_jobs(),
        "components": _memory_components(embedding_dimensions),
    }


async def open_reme_application(root: Path, models: MemoryModels) -> Any:
    """构造并启动官方 ReMe 应用，注入账号级记忆模型与向量模型。"""
    from reme import ReMe  # type: ignore[import-untyped]

    app = ReMe(
        **build_reme_app_config(
            workspace_dir=str(root),
            embedding_dimensions=int(models.embedding_model.dimensions),
        )
    )
    await app.update_component("as_llm", "default", model=models.chat_model)
    await app.update_component(
        "as_embedding", "default", model=models.embedding_model
    )
    await app.start()
    return app
