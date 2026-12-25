import { EllipsisOutlined } from "@ant-design/icons";
import { App, Button, Dropdown, Input, Modal, Typography, type MenuProps } from "antd";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import type { KbCard } from "../../api";
import { QueryState } from "../../components/QueryState";
import { CardGrid } from "../../components/ui/CardGrid";
import {
  KB_COPY,
  kbErrorMessage,
  kbStateHint,
} from "../../copy/knowledge";
import { formatDateTime, relativeTime } from "../../format/datetime";
import {
  useKbDocs,
  useKnowledgeBases,
  useRemoveKb,
} from "../../queries/kb";
import { KbMetaDialog } from "./KbMetaDialog";
import "./knowledge.css";

type DialogState =
  | { mode: "create" }
  | { mode: "edit"; kb: KbCard; focusField?: "name" | "description" };

function KbCardItem({
  kb,
  onOpen,
  onRename,
  onEditDescription,
  onDelete,
}: {
  kb: KbCard;
  onOpen: (kb: KbCard) => void;
  onRename: (kb: KbCard) => void;
  onEditDescription: (kb: KbCard) => void;
  onDelete: (kb: KbCard) => void;
}) {
  const docs = useKbDocs(kb.state === "attention" ? kb.kb_id : null);
  const failedCount =
    kb.state === "attention" && docs.data !== undefined
      ? docs.data.docs.filter((doc) => doc.state === "failed").length
      : undefined;
  const hint = kbStateHint(kb.state, failedCount);
  const description = kb.description.trim().length > 0
    ? kb.description
    : KB_COPY.noDescription;
  const menuItems: MenuProps["items"] = [
    { key: "rename", label: KB_COPY.rename },
    { key: "edit-description", label: KB_COPY.editDescription },
    { type: "divider" },
    { key: "delete", label: KB_COPY.delete, danger: true },
  ];
  const onMenuClick: MenuProps["onClick"] = ({ key, domEvent }) => {
    domEvent.stopPropagation();
    if (key === "rename") onRename(kb);
    else if (key === "edit-description") onEditDescription(kb);
    else if (key === "delete") onDelete(kb);
  };
  return (
    <div className="uw-kb-card" data-testid="kb-card">
      <button
        type="button"
        className="uw-kb-card-main"
        onClick={() => onOpen(kb)}
        aria-label={`打开知识库 ${kb.name}`}
      >
        <span className="uw-kb-card-head">
          <span className="uw-kb-card-name" title={kb.name}>{kb.name}</span>
          <span className="uw-kb-card-count">{KB_COPY.docCount(kb.doc_count)}</span>
        </span>
        <span className="uw-kb-card-desc">{description}</span>
        <span className="uw-kb-card-meta-row">
          <span
            className="uw-kb-card-meta"
            title={formatDateTime(kb.updated_at)}
          >
            {`最近更新：${relativeTime(kb.updated_at)}`}
          </span>
        </span>
        {hint !== null && <span className="uw-kb-card-hint">{hint}</span>}
      </button>
      <div className="uw-kb-card-menu">
        <Dropdown
          trigger={["click"]}
          placement="bottomRight"
          menu={{ items: menuItems, onClick: onMenuClick }}
        >
          <Button
            size="small"
            type="text"
            icon={<EllipsisOutlined />}
            aria-label={`更多操作 ${kb.name}`}
          />
        </Dropdown>
      </div>
    </div>
  );
}

export default function KnowledgeListPage() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const list = useKnowledgeBases();
  const removeKb = useRemoveKb();
  const [keyword, setKeyword] = useState("");
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<KbCard | null>(null);
  const [removing, setRemoving] = useState(false);

  const cards = list.data?.kbs ?? [];
  const visible = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    if (needle.length === 0) return cards;
    return cards.filter((kb) => kb.name.toLowerCase().includes(needle));
  }, [cards, keyword]);

  const confirmDelete = async () => {
    if (deleteTarget === null) return;
    setRemoving(true);
    try {
      const result = await removeKb.mutateAsync(deleteTarget.kb_id);
      if (result.status === 200) {
        message.success(KB_COPY.deleteSuccess);
        setDeleteTarget(null);
      } else {
        message.error(kbErrorMessage(result));
      }
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="uw-page">
      <div className="uw-page-inner">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">{KB_COPY.title}</h1>
            <p className="uw-page-sub">{KB_COPY.subtitle}</p>
          </div>
          <Button
            type="primary"
            size="large"
            onClick={() => setDialog({ mode: "create" })}
          >
            {KB_COPY.newKb}
          </Button>
        </div>
        <QueryState query={list}>
          {() => (
            <>
              {cards.length >= 2 && (
                <div className="uw-kb-toolbar">
                  <Input
                    allowClear
                    value={keyword}
                    onChange={(event) => setKeyword(event.target.value)}
                    placeholder={KB_COPY.searchKb}
                    aria-label={KB_COPY.searchKb}
                  />
                </div>
              )}
              {cards.length === 0 ? (
                <div className="uw-kb-empty">
                  <Typography.Text type="secondary">
                    {KB_COPY.emptyKb}
                  </Typography.Text>
                  <Button
                    type="primary"
                    onClick={() => setDialog({ mode: "create" })}
                  >
                    {KB_COPY.newKb}
                  </Button>
                </div>
              ) : visible.length === 0 ? (
                <div className="uw-kb-empty">
                  <Typography.Text type="secondary">
                    {KB_COPY.emptySearch}
                  </Typography.Text>
                </div>
              ) : (
                <CardGrid minItemWidth={280}>
                  {visible.map((kb) => (
                    <KbCardItem
                      key={kb.kb_id}
                      kb={kb}
                      onOpen={(card) => navigate(`/knowledge/${card.kb_id}`)}
                      onRename={(card) =>
                        setDialog({ mode: "edit", kb: card, focusField: "name" })
                      }
                      onEditDescription={(card) =>
                        setDialog({
                          mode: "edit",
                          kb: card,
                          focusField: "description",
                        })
                      }
                      onDelete={setDeleteTarget}
                    />
                  ))}
                </CardGrid>
              )}
            </>
          )}
        </QueryState>
      </div>
      <KbMetaDialog
        open={dialog !== null}
        mode={dialog?.mode ?? "create"}
        kbId={dialog?.mode === "edit" ? dialog.kb.kb_id : undefined}
        initialName={dialog?.mode === "edit" ? dialog.kb.name : undefined}
        initialDescription={dialog?.mode === "edit" ? dialog.kb.description : undefined}
        focusField={dialog?.mode === "edit" ? dialog.focusField : undefined}
        onCancel={() => setDialog(null)}
        onSaved={() => setDialog(null)}
      />
      <Modal
        open={deleteTarget !== null}
        title={deleteTarget === null ? "" : KB_COPY.deleteKbTitle(deleteTarget.name)}
        onOk={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
        okText={KB_COPY.confirmDelete}
        cancelText={KB_COPY.cancel}
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ autoFocus: true }}
        confirmLoading={removing}
      >
        <Typography.Text type="secondary">
          {KB_COPY.deleteKbDescription}
        </Typography.Text>
      </Modal>
    </div>
  );
}
