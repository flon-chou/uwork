import { useRef } from "react";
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

/** 单选组键盘（A4）：方向键移动＋选中跟随焦点，Home/End 跳首尾；roving tabindex 单一停靠点。 */
function useRovingKeys<T extends string>(
  ids: readonly T[],
  selected: string | null,
  onSelect: (id: T) => void,
) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (event: React.KeyboardEvent) => {
    const index = Math.max(0, ids.findIndex((id) => id === selected));
    let next = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      next = (index + 1) % ids.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      next = (index - 1 + ids.length) % ids.length;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = ids.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    refs.current[next]?.focus();
    onSelect(ids[next]!);
  };
  return { refs, onKeyDown };
}

export function WorkspaceMetaFields({
  icon,
  color,
  onIconChange,
  onColorChange,
}: WorkspaceMetaFieldsProps) {
  const iconKeys = useRovingKeys(WORKSPACE_ICON_IDS, icon, onIconChange);
  const colorKeys = useRovingKeys(WORKSPACE_COLOR_IDS, color, onColorChange);
  // 未选中时首项可 Tab（roving 恒有一个停靠点）
  const iconTabbable = icon == null ? 0 : WORKSPACE_ICON_IDS.findIndex((id) => id === icon);
  const colorTabbable = color == null ? 0 : WORKSPACE_COLOR_IDS.findIndex((id) => id === color);
  return (
    <div className="uw-ws-meta-fields">
      <div className="uw-ws-meta-field">
        <span className="uw-ws-meta-label">图标</span>
        <div
          className="uw-ws-icon-options"
          role="radiogroup"
          aria-label="工作空间图标"
          onKeyDown={iconKeys.onKeyDown}
        >
          {WORKSPACE_ICON_IDS.map((id, index) => (
            <button
              key={id}
              type="button"
              role="radio"
              ref={(node) => { iconKeys.refs.current[index] = node; }}
              tabIndex={index === iconTabbable ? 0 : -1}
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
        <div
          className="uw-ws-color-options"
          role="radiogroup"
          aria-label="工作空间颜色"
          onKeyDown={colorKeys.onKeyDown}
        >
          {WORKSPACE_COLOR_IDS.map((id, index) => (
            <button
              key={id}
              type="button"
              role="radio"
              ref={(node) => { colorKeys.refs.current[index] = node; }}
              tabIndex={index === colorTabbable ? 0 : -1}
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
