// 专家定义编辑器（US-PLT-04 界面要点）：分页签 人设/绑定/权限/授权要求/团队。
// 编辑新版本先经已登记详情 GET 读最新版定义预填（§4.9；目标 ID 来自选中记录）。
// 对外文案走 §4.8 披露口径：不出现「绝对安全／无法提取／加密不可破解」承诺。

import {useQuery} from '@tanstack/react-query';
import {Alert, App, Button, Form, Input, Modal, Tabs} from 'antd';
import {useEffect, useState} from 'react';
import {DefinitionInput, Expert, createExpert, getExpert, newDefinition} from '@/api/expert';
import DetailDrawer from '@/components/DetailDrawer';

export default function DefinitionEditor({
  open,
  expert,
  onCancel,
  onDone,
}: {
  open: boolean;
  expert: Expert | null; // null＝新建专家
  onCancel: () => void;
  onDone: () => void;
}) {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();
  const detail = useQuery({
    queryKey: ['expert', expert?.expert_id],
    queryFn: () => getExpert(expert!.expert_id),
    enabled: open && expert !== null,
  });

  // 编辑模式：以最新 definition_version 的定义预填（草稿或已发布均可作为新版本底稿）
  useEffect(() => {
    if (expert === null) {
      return;
    }
    const versions = detail.data?.versions ?? [];
    const latest = versions.length > 0
      ? versions.reduce((a, b) => (b.definition_version > a.definition_version ? b : a))
      : undefined;
    if (latest) {
      form.setFieldsValue({
        persona: latest.persona ?? '',
        bindings: stringifyJson(latest.bindings, '[]'),
        permissions: stringifyJson(latest.permissions, '[]'),
        authorization_requirements: stringifyJson(latest.authorization_requirements, '[]'),
        team_config: latest.team_config == null ? 'null' : JSON.stringify(latest.team_config),
      });
    }
  }, [expert, detail.data, form]);

  const submit = async (values: Record<string, string>) => {
    setBusy(true);
    try {
      const definition: DefinitionInput = {
        persona: values['persona'] ?? '',
        bindings: parseJson(values['bindings'], '[]'),
        permissions: parseJson(values['permissions'], '[]'),
        authorization_requirements: parseJson(values['authorization_requirements'], '[]'),
        team_config: parseJson(values['team_config'], 'null'),
      };
      if (expert) {
        await newDefinition(expert.expert_id, definition);
        message.success('新 definition_version 草稿已创建（发布前可继续编辑新版本）');
      } else {
        await createExpert({
          kind: values['kind'] || 'expert',
          display_name: values['display_name'] ?? '',
          summary: values['summary'],
          publisher: values['publisher'] ?? '',
          ...definition,
        });
        message.success('专家草稿已创建（含首版定义）');
      }
      form.resetFields();
      onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <DetailDrawer
      open={open}
      title={expert ? `编辑 ${expert.display_name}（新版本草稿）` : '新建专家（草稿＋首版定义）'}
      onClose={() => {
        form.resetFields();
        onCancel();
      }}
      width={720}>
      <Alert
        type="info"
        showIcon
        style={{marginBottom: 16}}
        title="人设与指令存储在云端并在会话中实时下发，不在本地磁盘留存；平台不对其内容做防提取承诺（§4.8 披露口径）。"
      />
      <Form form={form} layout="vertical" onFinish={submit} disabled={busy}>
        {!expert && (
          <>
            <Form.Item name="kind" label="类型" initialValue="expert">
              <Input placeholder="expert / team" />
            </Form.Item>
            <Form.Item name="display_name" label="名称" rules={[{required: true, message: '请输入名称'}]}>
              <Input />
            </Form.Item>
            <Form.Item name="publisher" label="发布者" rules={[{required: true, message: '请输入发布者'}]}>
              <Input />
            </Form.Item>
            <Form.Item name="summary" label="摘要">
              <Input />
            </Form.Item>
          </>
        )}
        <Tabs
          items={[
            {
              key: 'persona',
              label: '人设',
              forceRender: true,
              children: (
                <Form.Item
                  name="persona"
                  label="人设正文（仅经鉴权 detail 接口内存态下发）"
                  rules={[{required: true, message: '请输入人设正文'}]}>
                  <Input.TextArea rows={6} />
                </Form.Item>
              ),
            },
            {
              key: 'bindings',
              label: '绑定',
              forceRender: true,
              children: (
                <Form.Item name="bindings" label="绑定清单 JSON" initialValue="[]">
                  <Input.TextArea rows={5} />
                </Form.Item>
              ),
            },
            {
              key: 'permissions',
              label: '权限',
              forceRender: true,
              children: (
                <Form.Item name="permissions" label="权限 JSON" initialValue="[]">
                  <Input.TextArea rows={4} />
                </Form.Item>
              ),
            },
            {
              key: 'authorization',
              label: '授权要求',
              forceRender: true,
              children: (
                <Form.Item name="authorization_requirements" label="授权要求 JSON" initialValue="[]">
                  <Input.TextArea rows={4} />
                </Form.Item>
              ),
            },
            {
              key: 'team',
              label: '团队',
              forceRender: true,
              children: (
                <Form.Item name="team_config" label="团队配置 JSON（可选）" initialValue="null">
                  <Input.TextArea rows={4} />
                </Form.Item>
              ),
            },
          ]}
        />
        <Button type="primary" htmlType="submit" disabled={busy}>
          {expert ? '保存为新版本草稿' : '创建草稿'}
        </Button>
      </Form>
    </DetailDrawer>
  );
}

function parseJson(value: string | undefined, fallback: string): unknown {
  if (!value || !value.trim()) {
    return JSON.parse(fallback);
  }
  return JSON.parse(value);
}

function stringifyJson(value: unknown, fallback: string): string {
  if (value == null) {
    return fallback;
  }
  return JSON.stringify(value);
}
