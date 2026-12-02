// 能力图标上传/选择（D4/D5；§3.17 capability-icons）：上传即注册本地资产并回 icon_key；
// 只展示当前图标与操作，零远程 URL（图标经资产读取面渲染）。三类能力共用（编辑信息/新建入口/MCP 注册）。

import {DeleteOutlined, UploadOutlined} from '@ant-design/icons';
import {App, Button, Flex, Upload, theme} from 'antd';
import {useState} from 'react';
import type {CapabilityKind} from '@/components/CapabilityIcon';
import CapabilityIcon from '@/components/CapabilityIcon';
import {uploadCapabilityIcon} from '@/api/catalog';
import {ApiRequestError} from '@/api/http';

export default function CapabilityIconPicker({
  value,
  kind,
  onChange,
  disabled,
}: {
  value?: string | null;
  kind: CapabilityKind;
  onChange: (iconKey: string | null) => void;
  disabled?: boolean;
}) {
  const {token} = theme.useToken();
  const {message} = App.useApp();
  const [busy, setBusy] = useState(false);

  const upload = async (file: File) => {
    setBusy(true);
    try {
      const {icon_key: iconKey} = await uploadCapabilityIcon(file);
      onChange(iconKey);
      message.success('图标已上传并注册');
    } catch (cause) {
      const detail = cause instanceof ApiRequestError
        ? cause.problem.detail ?? cause.problem.title
        : undefined;
      message.error(`图标上传失败：${detail ?? '请检查类型与体积（png/jpg/svg）'}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flex align="center" gap={token.marginSM} wrap>
      <CapabilityIcon iconKey={value ?? null} kind={kind} size={40} />
      <Upload
        accept="image/png,image/jpeg,image/svg+xml"
        showUploadList={false}
        disabled={disabled || busy}
        beforeUpload={file => {
          void upload(file as File);
          return Upload.LIST_IGNORE;
        }}>
        <Button size="small" icon={<UploadOutlined />} loading={busy} disabled={disabled}>
          {value ? '更换图标' : '上传图标'}
        </Button>
      </Upload>
      {value && (
        <Button
          size="small"
          type="text"
          icon={<DeleteOutlined />}
          disabled={disabled || busy}
          onClick={() => onChange(null)}>
          清除
        </Button>
      )}
      <span style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>
        png/jpg/svg；只存本地资产，禁远程 URL
      </span>
    </Flex>
  );
}