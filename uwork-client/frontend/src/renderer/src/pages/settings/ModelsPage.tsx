import { useState } from "react";
import { Segmented, Typography } from "antd";
import { ModelRatioHover } from "../../components/ModelRatioHover";
import { QueryState } from "../../components/QueryState";
import { AddCustomModelModal } from "../../components/models/AddCustomModelModal";
import { CustomModelList } from "../../components/models/CustomModelList";
import { ModelManagementModal } from "../../components/models/ModelManagementModal";
import { useModelCatalog } from "../../queries/settings";

export function ModelsPage({ addOpen, manageOpen, onDialogChange }: {
  addOpen: boolean;
  manageOpen: boolean;
  onDialogChange: (next: null | "add" | "manage") => void;
}) {
  const catalog = useModelCatalog();
  const [tab, setTab] = useState<"platform" | "custom">("platform");

  return (
    <>
      <Segmented
        value={tab}
        aria-label="模型来源"
        onChange={(next) => setTab(next as "platform" | "custom")}
        options={[
          { label: "默认", value: "platform" },
          { label: "自定义", value: "custom" },
        ]}
      />
      {tab === "platform" ? (
        <QueryState query={catalog}>{() => (
          <div className="uw-model-list" role="list">
            {(catalog.data?.models ?? []).filter((row) => row.source !== "custom").map((row) => (
              <div key={row.model_id} role="listitem" className="uw-model-row">
                <div className="uw-model-row-main">
                  <span className="uw-model-row-name">{row.label || row.model_id}</span>
                  {!row.is_available && (
                    <Typography.Text type="secondary">
                      不可用：{row.unavailable_reason ?? "原因未知"}
                    </Typography.Text>
                  )}
                </div>
                <ModelRatioHover modelId={row.model_id} />
              </div>
            ))}
          </div>
        )}</QueryState>
      ) : (
        <CustomModelList onAdd={() => onDialogChange("add")} />
      )}
      <AddCustomModelModal open={addOpen} onClose={() => onDialogChange(null)} />
      <ModelManagementModal open={manageOpen} onClose={() => onDialogChange(null)} />
    </>
  );
}
