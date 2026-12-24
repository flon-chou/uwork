import { useMemo, useState } from "react";
import { Button, Empty, Input, Segmented } from "antd";
import { ModelPriceHover } from "../../components/ModelPriceHover";
import { QueryState } from "../../components/QueryState";
import { AddCustomModelModal } from "../../components/models/AddCustomModelModal";
import { CustomModelList } from "../../components/models/CustomModelList";
import { ModelIcon } from "../../components/models/ModelIcon";
import { ModelManagementModal } from "../../components/models/ModelManagementModal";
import { isEmbeddingModel } from "../../components/ModelPicker";
import { useModelCatalog } from "../../queries/settings";

export function ModelsPage({ addOpen, manageOpen, onDialogChange }: {
  addOpen: boolean;
  manageOpen: boolean;
  onDialogChange: (next: null | "add" | "manage") => void;
}) {
  const catalog = useModelCatalog();
  const [tab, setTab] = useState<"platform" | "custom">("platform");
  const [keyword, setKeyword] = useState("");
  const filteredModels = useMemo(() => {
    const source = (catalog.data?.models ?? []).filter(
      (row) => row.source !== "custom" && row.is_available && !isEmbeddingModel(row),
    );
    const text = keyword.trim().toLowerCase();
    return source.filter((row) => {
      if (text && !(row.label.toLowerCase().includes(text) || row.model_id.toLowerCase().includes(text))) {
        return false;
      }
      return true;
    });
  }, [catalog.data, keyword]);
  const hasModelFilters = keyword.trim() !== "";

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
        <>
          <div className="uw-model-filter">
            <Input.Search
              aria-label="搜索模型"
              placeholder="搜索名称或模型 ID"
              allowClear
              value={keyword}
              className="uw-model-search"
              onChange={(event) => setKeyword(event.target.value)}
            />
          </div>
          <QueryState query={catalog}>{() => (
            filteredModels.length === 0 ? (
              <Empty description={hasModelFilters ? "当前搜索无结果" : "暂无可用模型"}>
                {hasModelFilters && (
                  <Button size="small" onClick={() => { setKeyword(""); }}>
                    清空搜索
                  </Button>
                )}
              </Empty>
            ) : (
              <div className="uw-model-list" role="list">
                {filteredModels.map((row) => (
                  <div key={row.model_id} role="listitem" className="uw-model-row">
                    <ModelIcon iconUrl={row.icon_url} size={24} />
                    <div className="uw-model-row-main">
                      <span className="uw-model-row-name">{row.label || row.model_id}</span>
                    </div>
                    <ModelPriceHover modelId={row.model_id} modelName={row.label || row.model_id} />
                  </div>
                ))}
              </div>
            )
          )}</QueryState>
        </>
      ) : (
        <CustomModelList onAdd={() => onDialogChange("add")} />
      )}
      <AddCustomModelModal open={addOpen} onClose={() => onDialogChange(null)} />
      <ModelManagementModal
        open={manageOpen}
        onClose={() => onDialogChange(null)}
        onAdd={() => onDialogChange("add")}
      />
    </>
  );
}
