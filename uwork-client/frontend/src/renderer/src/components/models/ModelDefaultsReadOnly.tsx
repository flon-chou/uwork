import { Space, Tag, Typography } from "antd";
import type { ModelDefaultsResult } from "../../api";
import { QueryState } from "../QueryState";
import { formatDateTime } from "../../format/datetime";
import { useModelDefaults } from "../../queries/settings";

function sourceLabel(source: string | null): string | null {
  if (source === "platform") return "平台模型";
  if (source === "custom") return "本地档";
  return null;
}

function unavailableText(modelId: string | null): string {
  return modelId === null
    ? "尚未配置可用的向量模型，暂不能新建知识库。请联系平台管理员在系统设置中配置向量模型。"
    : "当前向量模型不可用，暂不能新建知识库。请联系平台管理员在系统设置中检查向量模型配置。";
}

/** 知识库新建弹窗只读展示建库使用的向量模型（不提供选择、切换或保存控件）。 */
export function ModelDefaultsReadOnly({ title = "建库使用的向量模型" }: { title?: string }) {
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
        {(data: ModelDefaultsResult) => {
          const entry = data.embedding_model;
          const source = sourceLabel(entry.source);
          const missing = entry.model_id === null;
          const statusLabel = entry.available ? "已就绪" : missing ? "未配置" : "未就绪";
          return (
            <>
              <div className="uw-model-defaults-row">
                <Space size={4} wrap className="uw-model-defaults-line">
                  <Typography.Text type="secondary" className="uw-model-defaults-label">
                    向量模型
                  </Typography.Text>
                  {!missing && (
                    <Typography.Text strong>{entry.label ?? entry.model_id}</Typography.Text>
                  )}
                  {source !== null && <Tag>{source}</Tag>}
                  {typeof entry.dimensions === "number" && <Tag>{entry.dimensions} 维</Tag>}
                  <Tag
                    className={
                      entry.available
                        ? "uw-model-defaults-tag-ok"
                        : "uw-model-defaults-tag-missing"
                    }
                  >
                    {statusLabel}
                  </Tag>
                </Space>
                {!entry.available && (
                  <Typography.Text type="secondary" className="uw-model-defaults-reason">
                    {unavailableText(entry.model_id)}
                  </Typography.Text>
                )}
              </div>
              <Typography.Text type="secondary" className="uw-model-defaults-reason">
                向量模型由平台统一配置。
              </Typography.Text>
            </>
          );
        }}
      </QueryState>
    </section>
  );
}
