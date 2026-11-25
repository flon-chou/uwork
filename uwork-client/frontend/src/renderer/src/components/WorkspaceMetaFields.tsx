import {
  WORKSPACE_COLOR_IDS,
  WORKSPACE_COLOR_LABELS,
  WORKSPACE_ICON_IDS,
  WORKSPACE_ICON_LABELS,
  WorkspaceIcon,
} from "./WorkspaceIcon";
import "./workspace.css";

export interface WorkspaceMetaFieldsProps {
  icon: string | null;
  color: string | null;
  onIconChange: (icon: string) => void;
  onColorChange: (color: string) => void;
}

export function WorkspaceMetaFields({
  icon,
  color,
  onIconChange,
  onColorChange,
}: WorkspaceMetaFieldsProps) {
  return (
    <div className="uw-ws-meta-fields">
      <div className="uw-ws-meta-field">
        <span className="uw-ws-meta-label">图标</span>
        <div className="uw-ws-icon-options" role="radiogroup" aria-label="工作空间图标">
          {WORKSPACE_ICON_IDS.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={icon === id}
              aria-label={`图标：${WORKSPACE_ICON_LABELS[id]}`}
              className="uw-ws-icon-option"
              onClick={() => onIconChange(id)}
            >
              <WorkspaceIcon icon={id} color={color} />
            </button>
          ))}
        </div>
      </div>
      <div className="uw-ws-meta-field">
        <span className="uw-ws-meta-label">颜色</span>
        <div className="uw-ws-color-options" role="radiogroup" aria-label="工作空间颜色">
          {WORKSPACE_COLOR_IDS.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={color === id}
              aria-label={`颜色：${WORKSPACE_COLOR_LABELS[id]}`}
              className={`uw-ws-color-option uw-ws-color-${id}`}
              onClick={() => onColorChange(id)}
            >
              <span className="uw-ws-color-dot" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
