/**
 * 模型偏好页「倍率」列单元（T-d05 三处之二，§5.7 展示位置②）。
 * 独立组件文件：Settings.tsx（泳道 c T-c03 建）偏好页表格以
 * `render: (_, record) => <ModelRatioColumn modelId={record.modelId} />` 挂接本列——
 * 本泳道不改 Settings.tsx，接线点在报告中注明。数据经 usePricing 单源（三处同值）。
 */

import { Popover } from "antd";
import { RatioDetail, RatioValue } from "./ModelRatioHover";

export function ModelRatioColumn({ modelId }: { modelId: string }) {
  return (
    <Popover content={<RatioDetail modelId={modelId} />} trigger="hover" placement="right">
      <span data-testid={`ratio-col-${modelId}`} style={{ cursor: "help" }}>
        <RatioValue modelId={modelId} />
      </span>
    </Popover>
  );
}
