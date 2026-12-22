import { Alert, Button, Drawer, Form, Input, Modal, Space, Tag, Typography, message } from "antd";
import { useRef, useState } from "react";
import type { KbCard, KbDisclosure, KbImportResult } from "../api";
import { useKbDocs, useKnowledgeBases } from "../queries/kb";
import { QueryState } from "../components/QueryState";
import { DataList } from "../components/ui/DataList";
import { DataRow } from "../components/ui/DataRow";
import { DangerButton } from "../components/ui/DangerButton";
import { ModelDefaultsReadOnly } from "../components/models/ModelDefaultsReadOnly";
import { describeError } from "../copy/errors";
import { useModelDefaults } from "../queries/settings";
import { kbStatusLabel } from "../copy/labels";

export default function Knowledge() {
  const list = useKnowledgeBases();
  const modelDefaults = useModelDefaults();
  const embeddingModel = modelDefaults.data?.embedding_model;
  const embeddingUnavailable = embeddingModel !== undefined && !embeddingModel.available;
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<KbCard | null>(null);
  const [disclosure, setDisclosure] = useState<KbDisclosure | null>(null);
  const [pendingImport, setPendingImport] = useState<{ filename: string; content: string }[]>([]);
  const [rebuildTarget, setRebuildTarget] = useState<KbCard | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [form] = Form.useForm<{ name: string }>();
  const docs = useKbDocs(selected?.kb_id ?? null);
  const refresh = async () => { await list.refetch(); if (selected !== null) await docs.refetch(); };
  const createKb = async () => {
    const values = await form.validateFields();
    const result = await window.uwork.kb?.create({ name: values.name });
    if (result === undefined) {
      message.error("知识库通道不可用");
      return;
    }
    if (result.status === 200) {
      message.success("知识库已创建，嵌入模型已锁定");
      setCreating(false);
      form.resetFields();
      await refresh();
    } else {
      const error = describeError(result);
      message.error(error.technicalDetail ?? error.message);
    }
  };
  const onFiles = async (files: FileList | null) => {
    if (files === null || files.length === 0 || selected === null) return;
    const pending = await Promise.all(Array.from(files).map((file) => new Promise<{ filename: string; content: string }>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => { const data = String(reader.result ?? ""); resolve({ filename: file.name, content: data.slice(data.indexOf(",") + 1) }); };
      reader.onerror = () => reject(reader.error ?? new Error("文件读取失败"));
      reader.readAsDataURL(file);
    })));
    setPendingImport(pending);
    const result = await window.uwork.kb?.disclosure(selected.kb_id, pending);
    if (result?.status === 200) setDisclosure(result.body as unknown as KbDisclosure);
    else { setPendingImport([]); message.error("导入告知读取失败，请重试"); }
  };
  const confirmImport = async () => {
    if (selected === null) return;
    const result = await window.uwork.kb?.importDocs(selected.kb_id, pendingImport, true);
    if (result?.status === 200) {
      const body = result.body as unknown as KbImportResult;
      message.info(`已提交 ${body.runs.length} 个文档导入`);
      setDisclosure(null);
      setPendingImport([]);
      await refresh();
    } else message.error("文档导入提交失败，请重试");
  };
  const removeKb = async (card: KbCard) => {
    const result = await window.uwork.kb?.remove(card.kb_id, true);
    if (result?.status === 200) { message.success("知识库已删除"); if (selected?.kb_id === card.kb_id) setSelected(null); await refresh(); }
    else message.error("删除失败");
  };
  const rebuild = async () => {
    if (rebuildTarget === null) return;
    const result = await window.uwork.kb?.rebuild(rebuildTarget.kb_id, true);
    if (result?.status === 200) {
      const body = result.body as unknown as KbImportResult;
      message.info(`已提交 ${body.runs.length} 个文档重建`);
      setRebuildTarget(null);
      await refresh();
    } else message.error("重建索引提交失败，请重试");
  };
  return (
    <div className="uw-page"><div className="uw-page-inner">
      <div className="uw-page-head">
        <div><h1 className="uw-page-title">知识库</h1><p className="uw-page-sub">本地库与云嵌入检索</p></div>
        <Button
          type="primary"
          size="large"
          disabled={embeddingUnavailable}
          title={embeddingUnavailable ? "账号级向量模型未就绪，暂不能新建知识库" : undefined}
          onClick={() => setCreating(true)}
        >
          新建知识库
        </Button>
      </div>
      <Space orientation="vertical" className="uw-stack">
        <ModelDefaultsReadOnly entries={["embedding"]} />
        <QueryState query={list} empty={(result) => (result?.kbs ?? []).length === 0}>{() => <DataList items={list.data?.kbs ?? []} rowKey="kb_id" render={(card) => (
          <DataRow key={card.kb_id} title={<Space size={4}><span>{card.name}</span><Tag>{card.embedding_model}</Tag>{card.embedding_source !== undefined && <Tag>{card.embedding_source === "local" ? "本地档" : "平台模型"}</Tag>}<Tag>{card.doc_count} 个文档</Tag><Tag>{kbStatusLabel(card.index_status)}</Tag></Space>}
            description={`嵌入维度 ${card.dimensions} · 嵌入模型建库后不可改`}
            actions={<Space size={4}><Button size="small" onClick={() => setSelected(card)}>查看文档</Button><Button size="small" onClick={() => setRebuildTarget(card)}>重建索引</Button><DangerButton size="small" confirmTitle={`删除知识库「${card.name}」？`}
              confirmDescription="将级联清理向量、文档记录与源文件（不可恢复）。"
              okText="确认删除" onConfirm={() => removeKb(card)}>删除</DangerButton></Space>} />
        )} />}</QueryState>
      </Space>
      <Modal
        title="新建知识库"
        open={creating}
        onOk={() => void createKb()}
        onCancel={() => setCreating(false)}
        okText="创建"
        cancelText="取消"
        okButtonProps={{ disabled: embeddingUnavailable }}
      >
        <Space orientation="vertical" className="uw-stack">
          <Form form={form} layout="vertical">
            <Form.Item name="name" label="库名" rules={[{ required: true, message: "库名不能为空" }]}>
              <Input placeholder="例如：政务档案库" />
            </Form.Item>
          </Form>
          <ModelDefaultsReadOnly entries={["embedding"]} title="建库使用的向量模型" />
          <Typography.Text type="secondary">
            建库后嵌入模型不可改，换模型须新建库（维度建库即定，切换需全量重嵌入）。
          </Typography.Text>
        </Space>
      </Modal>
      <Drawer title={`文档 · ${selected?.name ?? ""}`} open={selected !== null} onClose={() => setSelected(null)} size={720}>
        <Space orientation="vertical" className="uw-stack">
          <div data-testid="import-dropzone" onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => { event.preventDefault(); void onFiles(event.dataTransfer.files); }}>
            <input ref={fileInput} type="file" multiple hidden aria-label="选择导入文档" onChange={(event) => { void onFiles(event.target.files); event.target.value = ""; }} />
            <Button data-testid="import-trigger" onClick={() => fileInput.current?.click()}>导入文档（支持 Markdown、文本、PDF、Word）</Button>
            <Typography.Text type="secondary" className="uw-block-note">也可将文件拖入此处；本地解析阶段零外发。</Typography.Text>
          </div>
          <QueryState query={docs} empty={(result) => (result?.docs ?? []).length === 0}>{() => <DataList items={docs.data?.docs ?? []} rowKey="doc_id" render={(run) => (
            <DataRow key={run.doc_id} title={<Space size={4}><span>{run.filename}</span><Tag>{kbStatusLabel(run.status)}</Tag>{run.status === "ready" && <Tag>{run.chunks} 块</Tag>}</Space>} description={run.status === "error" ? `失败原因：${run.error}` : null} />
          )} />}</QueryState>
        </Space>
      </Drawer>
      <Modal title="云嵌入数据告知" open={disclosure !== null} okText="已知悉，开始导入" cancelText="取消" onOk={() => void confirmImport()} onCancel={() => { setDisclosure(null); setPendingImport([]); }}>
        {disclosure && <Space orientation="vertical"><Alert type="warning" title={`外发内容：${disclosure.outbound}`} /><Alert type="info" title={`目标服务：${disclosure.target_service}`} /><Alert type="info" title={`费用口径：${disclosure.cost}`} /><Typography.Text type="secondary">本地解析阶段零外发；仅分块与检索查询经云嵌入外发（{disclosure.file_count} 个文件）。</Typography.Text></Space>}
      </Modal>
      <Modal title="确认重建索引" open={rebuildTarget !== null} okText="确认重建" cancelText="取消" onOk={() => void rebuild()} onCancel={() => setRebuildTarget(null)}>
        重建会对文档重新分块并调用嵌入服务，会产生嵌入费用。确认后开始重建。
      </Modal>
    </div></div>
  );
}
