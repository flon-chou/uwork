import { LinkOutlined } from "@ant-design/icons";
import { App, Button, Select, Typography } from "antd";
import { useMemo, useState } from "react";
import { DataList } from "../../components/ui/DataList";
import { DataRow } from "../../components/ui/DataRow";
import { DangerButton } from "../../components/ui/DangerButton";
import { KB_COPY, kbErrorMessage } from "../../copy/knowledge";
import {
  useBindSpaceKb,
  useKnowledgeBases,
  useSpaceKbs,
  useUnbindSpaceKb,
} from "../../queries/kb";

/** 工作空间设置内「知识库」区块：沿用文件夹绑定形制（已绑定列表＋添加＋解绑）。 */
export function KbBindingPanel({ space }: { space: { id: string; name: string } }) {
  const { message } = App.useApp();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const bound = useSpaceKbs(space.id);
  const all = useKnowledgeBases();
  const bindKb = useBindSpaceKb(space.id);
  const unbindKb = useUnbindSpaceKb(space.id);
  const boundKbs = bound.data ?? [];
  const boundIds = useMemo(
    () => new Set(boundKbs.map((kb) => kb.kb_id)),
    [boundKbs],
  );
  const options = (all.data?.kbs ?? [])
    .filter((kb) => !boundIds.has(kb.kb_id))
    .map((kb) => ({
      value: kb.kb_id,
      label: `${kb.name}（${KB_COPY.docCount(kb.doc_count)}）`,
    }));

  const bind = async () => {
    if (selectedId === null) return;
    try {
      const result = await bindKb.mutateAsync(selectedId);
      if (result.status === 200) {
        message.success("知识库已绑定");
        setSelectedId(null);
        setActionError(null);
        return;
      }
      const detail = kbErrorMessage(result);
      setActionError(detail);
      message.error(detail);
    } catch {
      setActionError(KB_COPY.actionFail);
      message.error(KB_COPY.actionFail);
    }
  };

  const unbind = async (kbId: string) => {
    try {
      const result = await unbindKb.mutateAsync(kbId);
      if (result.status === 200) {
        message.success("已解绑（知识库与文档保留）");
        setActionError(null);
        return;
      }
      const detail = kbErrorMessage(result);
      setActionError(detail);
      message.error(detail);
    } catch {
      setActionError(KB_COPY.actionFail);
      message.error(KB_COPY.actionFail);
    }
  };

  return (
    <section aria-label={`${space.name} 知识库`} className="uw-ws-panel">
      <Typography.Text strong>「{space.name}」绑定知识库</Typography.Text>
      {bound.isPending ? (
        <Typography.Text type="secondary">知识库加载中…</Typography.Text>
      ) : bound.isError ? (
        <div className="uw-ws-query-error" role="status">
          <span>知识库加载失败</span>
          <Button size="small" onClick={() => void bound.refetch()}>重试</Button>
        </div>
      ) : boundKbs.length > 0 ? (
        <DataList
          items={boundKbs}
          rowKey="kb_id"
          render={(kb) => (
            <DataRow
              key={kb.kb_id}
              title={kb.name}
              description={KB_COPY.docCount(kb.doc_count)}
              actions={(
                <DangerButton
                  type="link"
                  size="small"
                  confirmTitle="确认解绑知识库"
                  confirmDescription="解绑只移除工作空间与知识库的关联，知识库本体与文档保留。"
                  okText="确认解绑"
                  onConfirm={() => void unbind(kb.kb_id)}
                >
                  解绑
                </DangerButton>
              )}
            />
          )}
        />
      ) : (
        <Typography.Text type="secondary" className="uw-block-note">
          暂无绑定知识库；该工作空间的会话将不会检索任何知识库。
        </Typography.Text>
      )}
      <div className="uw-kb-bind-row">
        <Select
          className="uw-kb-bind-select"
          aria-label="选择要绑定的知识库"
          placeholder="选择知识库"
          value={selectedId}
          onChange={(value: string | null) => setSelectedId(value)}
          options={options}
          loading={all.isPending}
          allowClear
          notFoundContent="没有可绑定的知识库"
        />
        <Button
          icon={<LinkOutlined />}
          loading={bindKb.isPending}
          disabled={selectedId === null}
          onClick={() => void bind()}
        >
          绑定知识库
        </Button>
      </div>
      {all.isError && (
        <div className="uw-ws-query-error" role="status">
          <span>{KB_COPY.readFail}</span>
          <Button size="small" onClick={() => void all.refetch()}>重试</Button>
        </div>
      )}
      {actionError !== null && (
        <div className="uw-ws-query-error" role="alert">
          <span>{actionError}</span>
        </div>
      )}
    </section>
  );
}
