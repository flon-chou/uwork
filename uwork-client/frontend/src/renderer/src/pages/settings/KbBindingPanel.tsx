import { PlusOutlined } from "@ant-design/icons";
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

/** 空间侧「知识库」绑定面板（US-CLI-206）：Modal 弹窗内形制（已绑定列表＋添加＋解绑二次确认）。 */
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
        message.success(KB_COPY.bindSuccess);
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
        message.success(KB_COPY.unbindSuccess);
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
    <section aria-label={`${space.name} 知识库`} className="uw-kb-bind-panel">
      <Typography.Text type="secondary" className="uw-kb-bind-intro">
        {KB_COPY.bindIntro}
      </Typography.Text>
      {bound.isPending ? (
        <div className="uw-kb-bind-status" role="status">
          <Typography.Text type="secondary">{KB_COPY.bindLoading}</Typography.Text>
        </div>
      ) : bound.isError ? (
        <div className="uw-ws-query-error" role="status">
          <span>{KB_COPY.bindLoadFail}</span>
          <Button size="small" onClick={() => void bound.refetch()}>{KB_COPY.retry}</Button>
        </div>
      ) : boundKbs.length > 0 ? (
        <div className="uw-kb-bind-list">
          <Typography.Text type="secondary" className="uw-kb-bind-caption">
            {`${KB_COPY.boundKbsLabel}（${boundKbs.length}）`}
          </Typography.Text>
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
                    confirmTitle={KB_COPY.unbindConfirmTitle}
                    confirmDescription={KB_COPY.unbindConfirmDescription}
                    okText={KB_COPY.unbindConfirmOk}
                    onConfirm={() => void unbind(kb.kb_id)}
                  >
                    {KB_COPY.unbind}
                  </DangerButton>
                )}
              />
            )}
          />
        </div>
      ) : (
        <div className="uw-kb-bind-empty">
          <Typography.Text type="secondary">{KB_COPY.bindEmpty}</Typography.Text>
        </div>
      )}
      <div className="uw-kb-bind-row">
        <Select
          className="uw-kb-bind-select"
          aria-label={KB_COPY.bindSelectAria}
          placeholder={KB_COPY.bindSelectPlaceholder}
          value={selectedId}
          onChange={(value: string | null) => setSelectedId(value)}
          options={options}
          loading={all.isPending}
          allowClear
          notFoundContent={KB_COPY.noBindableKb}
        />
        <Button
          type="primary"
          icon={<PlusOutlined />}
          loading={bindKb.isPending}
          disabled={selectedId === null}
          onClick={() => void bind()}
        >
          {KB_COPY.addKb}
        </Button>
      </div>
      {all.isError && (
        <div className="uw-ws-query-error" role="status">
          <span>{KB_COPY.readFail}</span>
          <Button size="small" onClick={() => void all.refetch()}>{KB_COPY.retry}</Button>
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
