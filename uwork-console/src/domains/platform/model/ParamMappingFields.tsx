// 参数映射结构化编辑器：透传白名单用 tags Select，rename 用 Form.List 键值行。
// 组件只持有受控值映射；协议选择与 PATCH 组装由 ChannelDrawer 负责。

import {Button, Flex, Form, Input, Select, theme, Typography} from 'antd';
import {forwardRef, useEffect, useImperativeHandle, useState} from 'react';

export interface ParamRenameRow {
  source: string;
  target: string;
}

export interface ParamMappingFieldsValue {
  passthroughFields: string[];
  rename: ParamRenameRow[];
}

export interface ParamMappingFieldsHandle {
  validate: () => Promise<boolean>;
}

interface ParamMappingFieldsProps {
  passthroughFields: string[];
  rename: ParamRenameRow[];
  onChange: (value: ParamMappingFieldsValue) => void;
  disabled?: boolean;
}

interface MappingFormValues {
  passthroughFields: string[];
  rename: ParamRenameRow[];
}

const ParamMappingFields = forwardRef<ParamMappingFieldsHandle, ParamMappingFieldsProps>(
  function ParamMappingFields({passthroughFields, rename, onChange, disabled}, ref) {
    const {token} = theme.useToken();
    const [form] = Form.useForm<MappingFormValues>();

    // 外部重置（例如切换渠道或保存成功）同步到局部 Form；用户自己输入产生的回写不再重复 setFieldsValue，
    // 避免 AntD 在每次按键后重置校验状态。
    useEffect(() => {
      const current = form.getFieldsValue(true) as Partial<MappingFormValues>;
      if (
        !sameStrings(current.passthroughFields ?? [], passthroughFields) ||
        !sameRows(current.rename ?? [], rename)
      ) {
        form.setFieldsValue({passthroughFields, rename});
      }
    }, [form, passthroughFields, rename]);

    useImperativeHandle(
      ref,
      () => ({
        validate: async () => {
          try {
            await form.validateFields();
            return true;
          } catch {
            return false;
          }
        },
      }),
      [form],
    );

    return (
      <Form
        form={form}
        component={false}
        layout="vertical"
        disabled={disabled}
        initialValues={{passthroughFields, rename}}
        onValuesChange={(_, values: MappingFormValues) =>
          onChange({
            passthroughFields: values.passthroughFields ?? [],
            rename: values.rename ?? [],
          })
        }>
        <Form.Item
          name="passthroughFields"
          label="透传字段"
          extra="仅白名单内的顶层参数会发送到上游；输入字段名后回车添加。"
          rules={[
            {required: true, type: 'array', min: 1, message: '至少配置一个透传字段'},
          ]}>
          <Select
            mode="tags"
            open={false}
            tokenSeparators={[',']}
            placeholder="例如 model、messages、stream"
          />
        </Form.Item>

        <Typography.Title level={5} style={{marginBottom: token.marginXS}}>
          原生字段映射
        </Typography.Title>
        <Typography.Paragraph type="secondary" style={{marginBottom: token.marginSM}}>
          将平台侧字段名映射为上游原生字段名；原字段不可重复。
        </Typography.Paragraph>
        <Form.List
          name="rename"
          rules={[
            {
              validator: async (_, rows: ParamRenameRow[] | undefined) => {
                const seen = new Set<string>();
                for (const row of rows ?? []) {
                  const source = row.source?.trim();
                  if (source && seen.has(source)) {
                    throw new Error('原字段不能重复');
                  }
                  if (source) {
                    seen.add(source);
                  }
                }
              },
            },
          ]}>
          {(fields, {add, remove}, {errors}) => (
            <>
              <Flex vertical gap={token.marginSM}>
                {fields.map((field, index) => (
                  <Flex key={field.key} gap={token.marginSM} align="flex-start">
                    <Form.Item
                      name={[field.name, 'source']}
                      noStyle
                      rules={[{required: true, whitespace: true, message: '请输入原字段'}]}>
                      <Input
                        aria-label="原字段"
                        placeholder="原字段"
                        style={{flex: 1}}
                      />
                    </Form.Item>
                    <Form.Item
                      name={[field.name, 'target']}
                      noStyle
                      rules={[{required: true, whitespace: true, message: '请输入目标字段'}]}>
                      <Input
                        aria-label="目标字段"
                        placeholder="目标字段"
                        style={{flex: 1}}
                      />
                    </Form.Item>
                    <Button
                      danger
                      aria-label={`删除映射 ${index + 1}`}
                      onClick={() => remove(field.name)}>
                      删除
                    </Button>
                  </Flex>
                ))}
              </Flex>
              <Form.ErrorList errors={errors} />
              <Button
                type="dashed"
                icon={<span aria-hidden="true">＋</span>}
                onClick={() => add({source: '', target: ''})}
                style={{marginTop: token.marginSM}}>
                添加映射
              </Button>
            </>
          )}
        </Form.List>
      </Form>
    );
  },
);

function sameStrings(left: string[], right: string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameRows(left: ParamRenameRow[], right: ParamRenameRow[]) {
  return (
    left.length === right.length &&
    left.every(
      (row, index) => row.source === right[index]?.source && row.target === right[index]?.target,
    )
  );
}

export default ParamMappingFields;
