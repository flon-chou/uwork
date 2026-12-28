// 变更二次确认弹层（US-PLT-01；P-3 console 半边）：展示变更 diff 与影响面，全部变更类页面共用。

import {Alert, App, Modal, Table} from 'antd';
import {useState} from 'react';
import {ApiRequestError, formatApiError} from '../api/http';

export interface DiffRow {
  field: string;
  before?: string | number | boolean | null;
  after?: string | number | boolean | null;
}

export interface ConfirmChangeProps {
  open: boolean;
  title: string;
  /** 变更前后值（元数据级；不含正文类内容） */
  diffRows?: DiffRow[];
  /** 影响面说明（一条或多条） */
  impact?: string | string[];
  confirmText?: string;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}

export default function ConfirmChange({
  open,
  title,
  diffRows,
  impact,
  confirmText = '确认执行',
  onConfirm,
  onCancel,
}: ConfirmChangeProps) {
  const {message} = App.useApp();
  const [confirming, setConfirming] = useState(false);

  const doConfirm = async () => {
    setConfirming(true);
    try {
      await onConfirm();
    } catch (e) {
      // UI-9：mutation 失败不静默——只呈现统一脱敏后的 detail/code/trace_id；
      // 不重抛（open 由父级受控，失败时父级未变更状态＝弹层保持可重试），重抛会成为未处理拒绝。
      // 错误体既无 code 也无 trace_id（空体、HTML、容器或框架默认错误 JSON）时才补 HTTP 状态码。
      if (e instanceof ApiRequestError) {
        const failure = formatApiError(e, '请稍后重试');
        const nonStandardStatus =
          e.problem.status > 0 && !e.problem.code && !e.problem.trace_id
            ? e.problem.status
            : undefined;
        const metadata = [
          failure.code,
          nonStandardStatus ? `HTTP ${nonStandardStatus}` : undefined,
          failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
        ].filter(Boolean);
        message.error(
          `执行失败：${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`,
        );
      } else {
        message.error('执行失败，请重试');
      }
    } finally {
      setConfirming(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`二次确认：${title}`}
      okText={confirmText}
      okButtonProps={{danger: true, loading: confirming}}
      onOk={doConfirm}
      onCancel={onCancel}
      width={480}
      destroyOnHidden>
      {impact && (
        <Alert
          type="warning"
          showIcon
          style={{marginBottom: 'var(--ant-margin)'}}
          message="影响面"
          description={
            <ul style={{margin: 0, paddingLeft: 'var(--ant-padding)'}}>
              {(Array.isArray(impact) ? impact : [impact]).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          }
        />
      )}
      {diffRows && diffRows.length > 0 && (
        <Table<DiffRow>
          size="small"
          rowKey="field"
          pagination={false}
          dataSource={diffRows}
          columns={[
            {title: '字段', dataIndex: 'field', key: 'field'},
            {title: '变更前', dataIndex: 'before', key: 'before', render: renderValue},
            {title: '变更后', dataIndex: 'after', key: 'after', render: renderValue},
          ]}
        />
      )}
    </Modal>
  );
}

function renderValue(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  if (typeof value === 'boolean') {
    return value ? '开' : '关';
  }
  return String(value);
}
