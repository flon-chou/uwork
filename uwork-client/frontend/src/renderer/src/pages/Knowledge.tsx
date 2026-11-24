// 知识库页（T-c07；US-CLI-75；§8.12；Q-7 已裁：云嵌入唯一档）：
// 库卡片（名称/文档数/嵌入模型徽标/索引状态）＋建库表单（嵌入模型建库锁定
// 明示「建库后不可改，切换模型=新建库」）＋导入（云嵌入告知弹层分别明示
// 外发片段/目标服务/费用，确认后才导入）＋文档状态机状态（失败显式 error
// 原因）＋删除级联二次确认＋重建索引（停句柄后一键重建派生态）。
// 数据经 kb.* IPC（内核 /v1/kb 面，§8.13）；渲染层零 electron 导入。

import {Alert, Button, Card, Form, Input, List, Modal, Select, Space, Tag, Typography, message} from "antd";
import {useEffect, useRef, useState} from "react";
import type {KbCard, KbDisclosure, KbDocRun} from "../api";

/** 云嵌入唯一档（Q-7：本地 Ollama 嵌入不支持、留演进位）。 */
const CLOUD_EMBEDDING_OPTIONS = [
  {value: "text-embedding-3-small", label: "云嵌入 · text-embedding-3-small（1536 维）"},
  {value: "text-embedding-3-large", label: "云嵌入 · text-embedding-3-large（3072 维）"},
];

const DIMENSIONS_BY_MODEL: Record<string, number> = {
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
};

const STATUS_TAG: Record<string, {color: string; text: string}> = {
  ready: {color: "green", text: "就绪"},
  indexing: {color: "blue", text: "索引中"},
  error: {color: "red", text: "失败"},
  pending: {color: "default", text: "待处理"},
  parsing: {color: "blue", text: "解析中"},
  chunking: {color: "blue", text: "分块中"},
};

export default function Knowledge() {
  const [kbs, setKbs] = useState<KbCard[]>([]);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<KbCard | null>(null);
  const [docs, setDocs] = useState<KbDocRun[]>([]);
  const [disclosure, setDisclosure] = useState<KbDisclosure | null>(null);
  const [pendingImport, setPendingImport] = useState<{filename: string; content: string}[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [form] = Form.useForm<{name: string; embedding_model: string}>();

  const refresh = async () => {
    const kb = window.uwork.kb;
    if (!kb) return;
    const result = await kb.list();
    setKbs(result.kbs);
  };

  useEffect(() => {
    void refresh();
  }, []);

  const openDocs = async (card: KbCard) => {
    setSelected(card);
    const kb = window.uwork.kb;
    if (!kb) return;
    const result = await kb.docs(card.kb_id);
    setDocs(result.docs);
  };

  const createKb = async () => {
    const values = await form.validateFields();
    const kb = window.uwork.kb;
    if (!kb) return;
    const result = await kb.create({
      name: values.name,
      embedding_model: values.embedding_model,
      dimensions: DIMENSIONS_BY_MODEL[values.embedding_model] ?? 1536,
    });
    if (result.status === 200) {
      message.success("知识库已创建（嵌入模型已锁定）");
      setCreating(false);
      form.resetFields();
      await refresh();
    } else {
      message.error("创建失败，请稍后重试");
    }
  };

  const startImport = async (files: {filename: string}[]) => {
    if (!selected) return;
    const kb = window.uwork.kb;
    if (!kb) return;
    // 云嵌入告知：分别明示外发片段/目标服务/费用（不以收费提示代替数据告知）
    setDisclosure(await kb.disclosure(selected.kb_id, files));
  };

  const onFiles = async (files: FileList | null) => {
    if (files === null || files.length === 0) return;
    try {
      const pending = await Promise.all(Array.from(files).map((file) => new Promise<{filename: string; content: string}>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result ?? "");
          const content = dataUrl.slice(dataUrl.indexOf(",") + 1);
          if (!dataUrl.includes(",")) reject(new Error("文件读取失败"));
          else resolve({filename: file.name, content});
        };
        reader.onerror = () => reject(reader.error ?? new Error("文件读取失败"));
        reader.readAsDataURL(file);
      })));
      setPendingImport(pending);
      await startImport(pending);
    } catch {
      message.error("文件读取失败，请重试");
    }
  };

  const confirmImport = async (files: {filename: string; content: string}[]) => {
    if (!selected) return;
    const kb = window.uwork.kb;
    if (!kb) return;
    const result = await kb.importDocs(selected.kb_id, files, true);
    setDisclosure(null);
    message.info(`已提交 ${result.runs.length} 个文档导入（异步索引，不阻塞）`);
    await openDocs(selected);
    await refresh();
  };

  const removeKb = (card: KbCard) => {
    Modal.confirm({
      title: `删除知识库「${card.name}」？`,
      content: "将级联清理向量、文档记录与源文件（不可恢复）。",
      okText: "确认删除",
      okButtonProps: {danger: true},
      cancelText: "取消",
      onOk: async () => {
        const kb = window.uwork.kb;
        if (!kb) return;
        const result = await kb.remove(card.kb_id, true);
        if (result.status === 200) {
          message.success("已删除（向量、记录与源文件级联清理）");
          if (selected?.kb_id === card.kb_id) setSelected(null);
          await refresh();
        } else {
          message.error("删除失败");
        }
      },
    });
  };

  const rebuild = async (card: KbCard) => {
    const kb = window.uwork.kb;
    if (!kb) return;
    const result = await kb.rebuild(card.kb_id, true);
    message.info(`重建已派生（${result.runs.length} 个文档重走管线）`);
    await openDocs(card);
  };

  return (
    <div className="uw-page">
      <div className="uw-page-inner">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">知识库</h1>
            <p className="uw-page-sub">本地库与云嵌入检索</p>
          </div>
          <Button type="primary" onClick={() => setCreating(true)}>新建知识库</Button>
        </div>
        {!window.uwork.kb && (
          <Alert
            type="warning"
            message="知识库通道不可用（本地内核通道未就绪），列表与建库暂不可用。"
            style={{marginBottom: 12}}
          />
        )}
        <Card>
          <List
            dataSource={kbs}
            locale={{emptyText: "暂无知识库"}}
            renderItem={(card) => (
              <List.Item
                actions={[
                  <Button key="open" size="small" onClick={() => void openDocs(card)}>查看文档</Button>,
                  <Button key="rebuild" size="small" onClick={() => void rebuild(card)}>重建索引</Button>,
                  <Button key="delete" size="small" danger onClick={() => removeKb(card)}>删除</Button>,
                ]}
              >
                <List.Item.Meta
                  title={
                    <Space>
                      <span>{card.name}</span>
                      <Tag color="geekblue">{card.embedding_model}</Tag>
                      <Tag>{card.doc_count} 个文档</Tag>
                      <Tag color={STATUS_TAG[card.index_status]?.color}>{STATUS_TAG[card.index_status]?.text ?? card.index_status}</Tag>
                    </Space>
                  }
                  description={`嵌入维度 ${card.dimensions} · collection ${card.collection}（嵌入模型建库后不可改，切换模型＝新建库）`}
                />
              </List.Item>
            )}
          />
        </Card>

        <Modal
          title="新建知识库"
          open={creating}
          onOk={() => void createKb()}
          onCancel={() => setCreating(false)}
          okText="创建"
          cancelText="取消"
        >
          <Form form={form} layout="vertical" initialValues={{embedding_model: "text-embedding-3-small"}}>
            <Form.Item name="name" label="库名" rules={[{required: true, message: "库名不能为空"}]}>
              <Input placeholder="例如：政务档案库" />
            </Form.Item>
            <Form.Item name="embedding_model" label="嵌入模型（云嵌入，经模型网关）">
              <Select options={CLOUD_EMBEDDING_OPTIONS} disabled />
            </Form.Item>
            <Alert
              type="warning"
              message="嵌入模型建库后不可更改：维度建库即定，切换模型须新建库并全量重嵌入。"
            />
          </Form>
        </Modal>

        <Modal
          title={`文档 · ${selected?.name ?? ""}`}
          open={selected !== null}
          footer={null}
          onCancel={() => setSelected(null)}
          width={720}
        >
          <Space direction="vertical" style={{width: "100%"}}>
            <input ref={fileInput} type="file" multiple hidden aria-label="选择导入文档"
              onChange={(event) => { void onFiles(event.target.files); event.target.value = ""; }} />
            <Button size="small" onClick={() => fileInput.current?.click()} data-testid="import-trigger">
              导入文档
            </Button>
            <List
              size="small"
              dataSource={docs}
              locale={{emptyText: "暂无文档"}}
              renderItem={(run) => (
                <List.Item>
                  <Space direction="vertical" size={0}>
                    <Space>
                      <span>{run.filename}</span>
                      <Tag color={STATUS_TAG[run.status]?.color}>{STATUS_TAG[run.status]?.text ?? run.status}</Tag>
                      {run.status === "ready" && <Tag>{run.chunks} 块</Tag>}
                    </Space>
                    {run.status === "error" && (
                      <Typography.Text type="danger" style={{fontSize: 12}}>失败原因：{run.error}</Typography.Text>
                    )}
                  </Space>
                </List.Item>
              )}
            />
          </Space>
        </Modal>

        <Modal
          title="云嵌入数据告知"
          open={disclosure !== null}
          okText="已知悉，开始导入"
          cancelText="取消"
          onOk={() => void confirmImport(pendingImport)}
          onCancel={() => { setDisclosure(null); setPendingImport([]); }}
        >
          {disclosure && (
            <Space direction="vertical" style={{width: "100%"}}>
              <Alert type="warning" message={`外发内容：${disclosure.outbound}`} />
              <Alert type="info" message={`目标服务：${disclosure.target_service}`} />
              <Alert type="info" message={`费用口径：${disclosure.cost}`} />
              <Typography.Text type="secondary">
                本地解析阶段零外发；仅分块与检索查询经云嵌入外发（{disclosure.file_count} 个文件）。
              </Typography.Text>
            </Space>
          )}
        </Modal>
      </div>
    </div>
  );
}
