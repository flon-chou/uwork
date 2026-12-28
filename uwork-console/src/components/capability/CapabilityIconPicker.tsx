// 能力图标控件（2026-12-04 R1–R7；§3.17 capability-icons）：
// 40×40 虚线「＋」框 / 预览＋右上角红色圆形删除角标；选择文件只做本地校验与 object URL 预览，
// 表单保存时才经 uploadCapabilityIcon 注册本地资产（取消零孤儿资产）；
// 预览一律 <img> 渲染，绝不内联 SVG/HTML；现有图标经资产读取面回显，空态不显示类型默认（＋框即空态）。

import {CloseOutlined, FileImageOutlined, PlusOutlined} from '@ant-design/icons';
import {Flex, Spin, Upload, theme} from 'antd';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import type {CapabilityKind} from '@/components/CapabilityIcon';
import {loadCapabilityIcon} from '@/components/capabilityIconRegistry';
import {uploadCapabilityIcon} from '@/api/catalog';

/** 表单保存前收集的图标选择状态：待注册文件 / 是否删除既有图标。 */
export interface CapabilityIconSelection {
  file: File | null;
  removed: boolean;
}

export const EMPTY_ICON_SELECTION: CapabilityIconSelection = {file: null, removed: false};

export const ICON_MAX_BYTES = 512 * 1024;
const ICON_ACCEPT = '.png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml';

/** 图标文件本地校验（类型/体积）；通过返回 null，否则返回可读原因。 */
export function validateIconFile(file: File): string | null {
  const name = file.name.toLowerCase();
  const typeOk = /\.(png|jpe?g|svg)$/.test(name)
    || file.type === 'image/png'
    || file.type === 'image/jpeg'
    || file.type === 'image/svg+xml';
  if (!typeOk) {
    return '图标须为 PNG/JPG/SVG 格式';
  }
  if (file.size > ICON_MAX_BYTES) {
    return `图标大小不能超过 512KB（当前 ${(file.size / 1024).toFixed(0)}KB）`;
  }
  return null;
}

/**
 * 保存时解析图标键：有待注册文件→先上传注册；删除→null；未改动→沿用现值。
 * 失败向上抛出（调用方停留表单并展示可读原因，不静默丢图标）。
 */
export async function resolveIconSelection(
  currentKey: string | null,
  selection: CapabilityIconSelection,
): Promise<string | null> {
  if (selection.file) {
    const {icon_key: iconKey} = await uploadCapabilityIcon(selection.file);
    return iconKey;
  }
  if (selection.removed) {
    return null;
  }
  return currentKey;
}

export default function CapabilityIconPicker(props: {
  /** 当前已注册图标键（编辑态回显；空态显示＋框，不显示类型默认） */
  value?: string | null;
  /** 目标能力类型/来源：表单空态不渲染类型默认，保留声明供消费方语义对齐（2026-12-04 D8） */
  kind: CapabilityKind;
  sourceType?: string | null;
  onChange: (next: CapabilityIconSelection) => void;
  disabled?: boolean;
  /** 保存中（图标注册请求进行时） */
  busy?: boolean;
  label?: ReactNode;
  hint?: boolean;
}) {
  const {value, onChange, disabled, busy, label, hint = true} = props;
  const {token} = theme.useToken();
  const [existingSrc, setExistingSrc] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [removed, setRemoved] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const previewRef = useRef<string | null>(null);

  // 既有图标经资产读取面回显；键变化时重取（删除后不再回显）
  useEffect(() => {
    if (!value || removed || selectedFile) {
      setExistingSrc(null);
      return;
    }
    let alive = true;
    setExistingSrc(null);
    void (async () => {
      const url = await loadCapabilityIcon(value);
      if (alive) setExistingSrc(url);
    })();
    return () => {
      alive = false;
    };
  }, [value, removed, selectedFile]);

  // 卸载时回收 object URL
  useEffect(() => () => {
    if (previewRef.current) {
      URL.revokeObjectURL(previewRef.current);
      previewRef.current = null;
    }
  }, []);

  const releasePreview = () => {
    if (previewRef.current) {
      URL.revokeObjectURL(previewRef.current);
      previewRef.current = null;
    }
    setPreviewUrl(null);
  };

  const selectFile = (file: File) => {
    const reason = validateIconFile(file);
    if (reason) {
      // 非法类型/超限：控件附近报错并保留原图
      setError(reason);
      return;
    }
    setError(null);
    releasePreview();
    const url = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
    previewRef.current = url;
    setPreviewUrl(url);
    setSelectedFile(file);
    setRemoved(false);
    onChange({file, removed: false});
  };

  const removeIcon = () => {
    setError(null);
    releasePreview();
    setSelectedFile(null);
    setRemoved(true);
    onChange({file: null, removed: true});
  };

  const hasIcon = selectedFile !== null || (!removed && Boolean(value));
  const imageSrc = previewUrl ?? (selectedFile ? null : removed ? null : existingSrc);
  const inactive = disabled || busy;

  const trigger = hasIcon ? (
    <button
      type="button"
      aria-label="替换图标"
      disabled={inactive}
      style={{
        width: token.controlHeightLG,
        height: token.controlHeightLG,
        // 有图直渲：无背景框、无内边距、不强制圆角（2026-12-04 F2）
        padding: imageSrc ? 0 : token.marginXXS,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: imageSrc ? 'transparent' : 'var(--mk-bg-container)',
        border: imageSrc ? 'none' : '1px solid var(--mk-border-default)',
        borderRadius: imageSrc ? 0 : token.borderRadiusLG,
        cursor: inactive ? 'not-allowed' : 'pointer',
        overflow: imageSrc ? 'visible' : 'hidden',
      }}>
      {busy ? (
        <Spin size="small" />
      ) : imageSrc ? (
        <img
          src={imageSrc}
          alt="能力图标"
          draggable={false}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            padding: 0,
            borderRadius: 0,
          }}
        />
      ) : (
        <FileImageOutlined style={{color: 'var(--mk-text-tertiary)'}} />
      )}
    </button>
  ) : (
    <button
      type="button"
      aria-label="上传图标"
      disabled={inactive}
      style={{
        width: token.controlHeightLG,
        height: token.controlHeightLG,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'transparent',
        border: '1px dashed var(--mk-border-strong)',
        borderRadius: token.borderRadiusLG,
        color: 'var(--mk-text-tertiary)',
        cursor: inactive ? 'not-allowed' : 'pointer',
      }}>
      {busy ? <Spin size="small" /> : <PlusOutlined />}
    </button>
  );

  return (
    <Flex vertical gap={token.marginXXS} style={{flex: 'none'}}>
      {label && (
        <span style={{color: 'var(--mk-text-secondary)', fontSize: token.fontSizeSM}}>{label}</span>
      )}
      <div style={{position: 'relative', width: token.controlHeightLG + token.marginXXS, height: token.controlHeightLG + token.marginXXS}}>
        <Upload
          accept={ICON_ACCEPT}
          showUploadList={false}
          disabled={inactive}
          beforeUpload={file => {
            selectFile(file as File);
            return Upload.LIST_IGNORE;
          }}>
          <span style={{display: 'inline-flex'}}>{trigger}</span>
        </Upload>
        {hasIcon && !busy && (
          <button
            type="button"
            aria-label="删除图标"
            disabled={inactive}
            onClick={event => {
              event.stopPropagation();
              removeIcon();
            }}
            style={{
              position: 'absolute',
              top: -token.marginXS,
              right: -token.marginXS,
              width: token.controlHeightSM,
              height: token.controlHeightSM,
              padding: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'transparent',
              border: 'none',
              cursor: inactive ? 'not-allowed' : 'pointer',
            }}>
            <span
              style={{
                width: token.controlHeightXS,
                height: token.controlHeightXS,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '50%',
                background: token.colorError,
                color: token.colorTextLightSolid,
                fontSize: token.fontSizeSM - 2,
              }}>
              <CloseOutlined />
            </span>
          </button>
        )}
      </div>
      {error && (
        <span role="alert" style={{color: token.colorError, fontSize: token.fontSizeSM}}>
          {error}
        </span>
      )}
      {hint && (
        <span style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>
          支持 PNG/JPG/SVG，最大 512KB
        </span>
      )}
    </Flex>
  );
}