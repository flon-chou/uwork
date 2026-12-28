import {Button, Tooltip} from 'antd';
import type {ButtonProps} from 'antd';
import type {CapabilityGate} from './capabilityMeta';

/** 门禁按钮：禁用态统一带原因 Tooltip，避免各组件漏写禁用原因。 */
export default function GatedButton({gate, ...props}: ButtonProps & {gate: CapabilityGate}) {
  if (gate.allowed) {
    return <Button {...props} />;
  }
  return (
    <Tooltip title={gate.reason ?? undefined}>
      <span style={{display: 'inline-flex'}}>
        <Button {...props} disabled />
      </span>
    </Tooltip>
  );
}
