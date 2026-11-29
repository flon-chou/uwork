// 旧智能体定义转换导入页（US-PLT-13）：上传→转换预览（展示摘要＋完整转换定义＋缺件项）→补齐或确认→导入（建草稿）。
// 确认导入提交预览返回的完整转换定义原文（不从摘要回造，§4.9 登记口径）。

import StatusTag from '@/components/StatusTag';
import {Alert, App, Button, Card, Steps, Table, Tag, Upload, theme} from 'antd';
import {useState} from 'react';
import {ApiRequestError, request} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import DataTable from '@/components/DataTable';
import HelpDrawer from '@/components/HelpDrawer';
import PageHeader from '@/components/PageHeader';

interface PreviewBinding {
  capability_id: string;
  kind: string;
  version_range?: string;
  missing: boolean;
}

/** 完整转换定义：与确认导入请求体 definition 字段同形，原样回传使用。 */
interface ImportDefinition {
  display_name?: string;
  summary?: string;
  persona: string;
  bindings: unknown;
  permissions: unknown;
  authorization_requirements: unknown;
  team_config: unknown;
}

interface PreviewItem {
  display_name: string;
  summary?: string;
  persona_excerpt: string;
  definition: ImportDefinition;
  bindings: PreviewBinding[];
  missing_bindings: Array<{capability_id: string; reason: string}>;
  unmapped_sections: Array<{section: string; reason: string}>;
  team_config?: string | null;
}

export default function ExpertImportPage() {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const {token} = theme.useToken();
  const [file, setFile] = useState<File | null>(null);
  const [items, setItems] = useState<PreviewItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  // 危险变更二次确认（§7.2：导入补二次确认）——先选目标项，经 ConfirmChange 确认后再导入
  const [confirming, setConfirming] = useState<PreviewItem | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  const preview = async () => {
    if (!file) {
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const result = await request<{items: PreviewItem[]}>('/api/v1/admin/experts/import-preview', {
        method: 'POST',
        rawBody: form,
      });
      setItems(result.items);
      message.success(`解析完成：${result.items.length} 个旧智能体定义`);
    } catch (e) {
      message.error(e instanceof ApiRequestError ? e.problem.detail ?? '解析失败' : '解析失败');
    } finally {
      setBusy(false);
    }
  };

  const doImport = async () => {
    const item = confirming;
    if (!item) {
      return;
    }
    setBusy(true);
    try {
      await request('/api/v1/admin/experts/import', {
        method: 'POST',
        body: {
          kind: 'expert',
          display_name: item.display_name,
          // 完整转换定义原文回传（人设全文在此节；persona_excerpt 仅展示摘要）
          definition: item.definition,
        },
      });
      message.success(`「${item.display_name}」已导入为草稿（到「专家 · 定义管理」完善人设全文并发布）`);
      setConfirming(null);
    } catch (e) {
      message.error(e instanceof ApiRequestError ? e.problem.detail ?? '导入失败' : '导入失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="智能体定义导入"
        description="迁移工具：旧云端资产一次性转换（人设→persona、能力绑定→bindings、团队配置→team_config）"
        actions={
          <Button onClick={() => setHelpOpen(true)}>帮助</Button>
        }
      />
      <Card>
      <Steps
        size="small"
        current={items ? 1 : 0}
        items={[
          {title: '上传旧定义导出文件'},
          {title: '转换预览（完整项/缺件项）'},
          {title: '补齐或确认'},
          {title: '导入为草稿（发布走专家管理流）'},
        ]}
      />
      <Alert
        type="info"
        showIcon
        style={{margin: token.marginMD}}
        title="三要素映射：人设→persona、能力绑定→bindings、团队配置→team_config；无对应能力的绑定标记缺件（不阻塞导入，持续提示补齐）。旧智能体定义是唯一迁移的旧云端资产。"
      />
      <Upload.Dragger
        maxCount={1}
        beforeUpload={f => {
          setFile(f);
          return false;
        }}
        onRemove={() => {
          setFile(null);
          setItems(null);
        }}
        fileList={file ? [{uid: '1', name: file.name, status: 'done'}] : []}>
        拖拽或点击选择旧定义导出 JSON 文件
      </Upload.Dragger>
      <Button type="primary" style={{marginTop: 12}} disabled={!file || busy} onClick={preview}>
        {busy ? '解析中…' : '上传并转换预览'}
      </Button>
      {items && (
        <div style={{marginTop: 16}}>
          {items.map((item, index) => (
            <Card key={index} size="small" title={item.display_name} style={{marginBottom: 12}}>
              <p>
                <Tag>人设</Tag>
                {item.persona_excerpt}
              </p>
              <DataTable
                size="small"
                rowKey="capability_id"
                pagination={false}
                dataSource={item.bindings}
                columns={[
                  {title: 'capability_id', dataIndex: 'capability_id', key: 'id'},
                  {title: '类型', dataIndex: 'kind', key: 'kind'},
                  {title: '版本区间', dataIndex: 'version_range', key: 'range', render: (v?: string) => v ?? '—'},
                  {
                    title: '状态',
                    dataIndex: 'missing',
                    key: 'missing',
                    render: (missing: boolean) =>
                      missing ? <StatusTag status="pending" label="缺件（待补齐）" /> : <StatusTag status="published" label="完整" />,
                  },
                ]}
              />
              {item.missing_bindings.length > 0 && (
                <Alert
                  style={{marginTop: 8}}
                  type="warning"
                  showIcon
                  title={`缺件清单（不阻塞导入，持续提示补齐）：${item.missing_bindings
                    .map(m => `${m.capability_id}（${m.reason}）`)
                    .join('；')}`}
                />
              )}
              {item.unmapped_sections.length > 0 && (
                <Alert
                  style={{marginTop: 8}}
                  type="info"
                  showIcon
                  title={`无法映射的旧段（不臆造，需确认放弃或补齐）：${item.unmapped_sections
                    .map(s => s.section)
                    .join('、')}`}
                />
              )}
              <Button style={{marginTop: 12}} disabled={busy} onClick={() => setConfirming(item)}>
                确认导入为草稿
              </Button>
            </Card>
          ))}
        </div>
      )}
    </Card>
      <ConfirmChange
        open={confirming !== null}
        title={`导入旧定义「${confirming?.display_name ?? ''}」`}
        impact={[
          '导入为草稿专家（含首版完整转换定义，人设全文原样入库）',
          '缺件绑定不阻塞导入，导入后在专家管理持续提示补齐',
          '发布走专家管理版本化发布流（本页不发布）',
        ]}
        onConfirm={doImport}
        onCancel={() => setConfirming(null)}
      />
      <HelpDrawer open={helpOpen} onClose={() => setHelpOpen(false)} title="智能体定义导入帮助">
        前置条件：持有旧云端的智能体定义导出文件（JSON）。操作顺序：①上传导出文件；②查看转换预览
        （完整项与缺件项）；③对缺件项补齐对应能力或确认跳过；④确认后导入为草稿专家。失败恢复：
        解析失败时更换合法导出文件重试；导入失败按错误提示修正后重新提交，已导入草稿不受影响。
        影响面：本页只创建草稿、不发布；旧智能体定义是唯一迁移的旧云端资产，重复导入会产生重复草稿。
      </HelpDrawer>
    </>
  );
}