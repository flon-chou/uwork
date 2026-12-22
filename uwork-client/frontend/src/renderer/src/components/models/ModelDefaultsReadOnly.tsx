import { Space, Tag, Typography } from "antd";
import type { ModelDefaultEntry, ModelDefaultsResult } from "../../api";
import { QueryState } from "../QueryState";
import { formatDateTime } from "../../format/datetime";
import { useModelDefaults } from "../../queries/settings";

export type ModelDefaultKind = "memory" | "embedding";

const KIND_LABEL: Record<ModelDefaultKind, string> = {
  memory: "记忆模型",
  embedding: "向量模型",
};

const IMPACT: Record<ModelDefaultKind, string> = {
  memory: "记忆写回与记忆整理不可用",
  embedding: "记忆索引、知识库建库与检索不可用",
};

function sourceLabel(entry: ModelDefaultEntry, kind: ModelDefaultKind): string | null {
  if (entry.source === "platform") return "平台模型";
  if (entry.source === "custom") return kind === "embedding" ? "本地档" : "自定义模型";
  return null;
}

function EntryRow({ kind, entry }: { kind: ModelDefaultKind; entry: ModelDefaultEntry }) {
  const source = sourceLabel(entry, kind);
  const missing = entry.model_id === null;
  const statusLabel = entry.available ? "已就绪" : missing ? "未配置" : "未就绪";
  return (
    <div className="uw-model-defaults-row">
      <Space size={4} wrap className="uw-model-defaults-line">
        <Typography.Text type="secondary" className="uw-model-defaults-label">
          {KIND_LABEL[kind]}
        </Typography.Text>
        {!missing && <Typography.Text strong>{entry.label ?? entry.model_id}</Typography.Text>}
        {source !== null && <Tag>{source}</Tag>}
        {kind === "embedding" && typeof entry.dimensions === "number" && (
          <Tag>{entry.dimensions} 维</Tag>
        )}
        <Tag className={entry.available ? "uw-model-defaults-tag-ok" : "uw-model-defaults-tag-missing"}>
          {statusLabel}
        </Tag>
      </Space>
      {!entry.available && (
        <Typography.Text type="secondary" className="uw-model-defaults-reason">
          {entry.reason ?? "未配置或不可用"}；影响：{IMPACT[kind]}。
        </Typography.Text>
      )}
    </div>
  );
}

/** 账号级记忆模型／向量模型只读展示（不提供任何选择、切换或保存控件）。 */
export function ModelDefaultsReadOnly({ entries, title = "当前生效模型" }: {
  entries: ModelDefaultKind[];
  title?: string;
}) {
  const query = useModelDefaults();
  return (
    <section className="uw-model-defaults" aria-label={title}>
      <div className="uw-model-defaults-head">
        <Typography.Text strong>{title}</Typography.Text>
        {query.data !== undefined && (
          <Typography.Text type="secondary" className="uw-model-defaults-meta">
            配置版本 v{query.data.version}
            {query.data.updated_at !== null ? ` · 更新于 ${formatDateTime(query.data.updated_at)}` : ""}
          </Typography.Text>
        )}
      </div>
      <QueryState query={query}>
        {(data: ModelDefaultsResult) => (
          <>
            {entries.map((kind) => (
              <EntryRow
                key={kind}
                kind={kind}
                entry={kind === "memory" ? data.memory_model : data.embedding_model}
              />
            ))}
            <Typography.Text type="secondary" className="uw-model-defaults-reason">
              由平台统一配置，客户端仅只读展示。
            </Typography.Text>
          </>
        )}
      </QueryState>
    </section>
  );
}
