// 变更二次确认弹层（US-PLT-01；P-3 console 半边）：展示变更 diff 与影响面，全部变更类页面共用。

import {Alert, Modal, Table} from 'antd';
import {useState} from 'react';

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
  const [confirming, setConfirming] = useState(false);

  const doConfirm = async () => {
    setConfirming(true);
    try {
      await onConfirm();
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
      destroyOnHidden>
      {impact && (
        <Alert
          type="warning"
          showIcon
          style={{marginBottom: 16}}
          message="影响面"
          description={
            <ul style={{margin: 0, paddingLeft: 18}}>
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
