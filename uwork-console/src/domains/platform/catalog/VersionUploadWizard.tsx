// 版本上传向导（US-PLT-02 界面）：上传→解析结果（三分类错误文案）→扫描结论摘要→草稿→发布。

import {Alert, App, Button, Form, Input, Modal, Steps, Upload, theme} from 'antd';
import {useState} from 'react';
import {ApiRequestError} from '@/api/http';
import {
  type Capability,
  CapabilityVersion,
  capabilityErrorText,
  publishVersion,
  updateCapabilityInfo,
  uploadVersion,
} from '@/api/catalog';
import CapabilityIconPicker, {
  EMPTY_ICON_SELECTION,
  resolveIconSelection,
  type CapabilityIconSelection,
} from '@/components/capability/CapabilityIconPicker';
import ConfirmChange from '@/components/ConfirmChange';

export default function VersionUploadWizard({
  open,
  capabilityId,
  capability,
  kindLabel = '能力',
  onCancel,
  onDone,
}: {
  open: boolean;
  capabilityId: string | null;
  /** 目标能力（回显当前图标并在保存时按需更新；缺省时仅上传版本、不提供图标入口） */
  capability?: Capability | null;
  kindLabel?: string;
  onCancel: () => void;
  onDone: () => void;
}) {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const {token} = theme.useToken();
  const [file, setFile] = useState<File | null>(null);
  const [uploaded, setUploaded] = useState<CapabilityVersion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [iconSelection, setIconSelection] =
    useState<CapabilityIconSelection>(EMPTY_ICON_SELECTION);

  const submit = async ({version}: {version: string}) => {
    if (!capabilityId || !file || !version) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // D-3（R4 口径）：保存时先注册图标；失败停留在表单，不产生半成品版本
      const iconKey = capability
        ? await resolveIconSelection(capability.icon_key ?? null, iconSelection)
        : null;
      const result = await uploadVersion(capabilityId, version, file);
      if (capability && (capability.icon_key ?? null) !== iconKey) {
        try {
          await updateCapabilityInfo(capabilityId, {
            display_name: capability.display_name,
            // 只回传既有运营覆盖（无覆盖留空，不把派生摘要写成覆盖）
            summary: capability.summary_override ?? '',
            category_code: capability.category_code ?? '',
            icon_key: iconKey ?? '',
          });
        } catch (cause) {
          const failure = cause instanceof ApiRequestError
            ? capabilityErrorText(cause.problem.code, cause.problem.detail)
            : '图标更新失败，请稍后在编辑信息中重试';
          message.warning(`版本已入库，但图标更新失败：${failure}`);
        }
      }
      setUploaded(result);
      message.success(`版本 ${version} 已入库为草稿`);
    } catch (e) {
      setError(e instanceof ApiRequestError ? capabilityErrorText(e.problem.code, e.problem.detail) : '上传失败');
    } finally {
      setBusy(false);
    }
  };

  const doPublish = async () => {
    if (!capabilityId || !uploaded) {
      return;
    }
    await publishVersion(capabilityId, uploaded.version);
    message.success(`版本 ${uploaded.version} 已发布，市场可见`);
    reset();
    onDone();
  };

  const reset = () => {
    setFile(null);
    setUploaded(null);
    setError(null);
    setPublishing(false);
    setIconSelection(EMPTY_ICON_SELECTION);
  };

  const scan = uploaded?.capability_json?.uwork_scan;

  return (
    <Modal
      open={open}
      title={`上传${kindLabel}新版本（上传→解析→扫描→草稿→发布）`}
      footer={null}
      onCancel={() => {
        reset();
        onCancel();
      }}
      width={720}>
      <Steps
        size="small"
        current={uploaded ? 2 : 0}
        items={[
          {title: '上传 zip'},
          {title: '解析与扫描', description: uploaded ? '结构校验' : undefined},
          {title: '草稿'},
          {title: '发布'},
        ]}
      />
      {error && <Alert type="error" showIcon title={error} style={{marginTop: token.margin}} />}
      {!uploaded && (
        <Form layout="vertical" onFinish={submit} style={{marginTop: token.margin}}>
          {capability && (
            <div style={{marginBottom: token.marginMD}}>
              <div style={{
                fontSize: token.fontSizeSM,
                color: 'var(--mk-text-secondary)',
                marginBottom: token.marginXXS,
              }}>
                草稿图标（回显当前图标；可更换或删除，随本次保存注册）
              </div>
              <CapabilityIconPicker
                value={capability.icon_key ?? null}
                kind={capability.kind}
                sourceType={capability.source_type}
                onChange={setIconSelection}
                disabled={busy}
                busy={busy}
              />
            </div>
          )}
          <Form.Item
            name="version"
            label="版本号（语义化，如 1.2.0）"
            rules={[
              {required: true, message: '请输入版本号'},
              {pattern: /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/, message: '须为语义化版本'},
            ]}>
            <Input placeholder="1.2.0" />
          </Form.Item>
          <Form.Item label="制品 zip（根目录须含 capability.json 与类型入口文件）" required>
            <Upload.Dragger
              maxCount={1}
              beforeUpload={(f) => {
                setFile(f);
                return false;
              }}
              onRemove={() => setFile(null)}
              fileList={file ? [{uid: '1', name: file.name, status: 'done'}] : []}>
              拖拽或点击选择 zip 文件
            </Upload.Dragger>
          </Form.Item>
          <UploadActions busy={busy} disabled={!file} />
        </Form>
      )}
      {uploaded && scan && (
        <div style={{marginTop: token.margin}}>
          <Alert
            type="success"
            showIcon
            title={`扫描结论：${scan.verdict ?? 'structural-pass'}（条目 ${scan.entry_count ?? '-'}／解压 ${(scan.uncompressed_bytes ?? 0) + ' 字节'}）`}
            description={scan.note}
          />
          <p style={{marginTop: token.marginSM}}>
            sha256：<code>{uploaded.archive_sha256}</code>
            <br />
            签名（Ed25519，base64）：<code>{uploaded.signature.slice(0, 24)}…</code>
          </p>
          <ConfirmChange
            open={publishing}
            title={`发布版本 ${uploaded.version}`}
            diffRows={[
              {field: '版本状态', before: 'draft', after: 'published'},
            ]}
            impact={['发布后市场可见、客户端可安装', '同版本不可再次发布（版本不可变）']}
            onConfirm={doPublish}
            onCancel={() => setPublishing(false)}
          />
          <a onClick={() => setPublishing(true)}>进入发布确认 →</a>
          <br />
          <a style={{marginTop: token.marginXS, display: 'inline-block'}} onClick={() => { reset(); onDone(); }}>
            保留草稿，稍后发布
          </a>
        </div>
      )}
    </Modal>
  );
}

function UploadActions({busy, disabled}: {busy: boolean; disabled: boolean}) {
  return (
    <Button type="primary" htmlType="submit" disabled={busy || disabled}>
      {busy ? '上传中…' : '上传并解析扫描'}
    </Button>
  );
}
