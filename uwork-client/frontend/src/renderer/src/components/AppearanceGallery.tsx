import { useRef } from "react";
import { CheckOutlined } from "@ant-design/icons";
import { Segmented, Tooltip, message } from "antd";
import { appearanceStore, useAppearanceSelection } from "../appearanceStore";
import { defaultThemes, wallpaperThemes, type ThemeMeta } from "../theme/registry";
import type { AppearanceSelection } from "../../../shared/appearance";

/**
 * 主题库画廊（US-CLI-70，2026-12）：「默认外观」区（浅色/深色两卡，上方分段控件
 * 浅色/深色/跟随系统）＋「壁纸主题」区（四张壁纸卡）。切换语义＝选哪个立即应用哪个，
 * 持久化失败回滚并提示；方向键/Home/End 主题卡间移动且选中跟随焦点（roving tabindex）。
 * 主题卡自带 data-uw-brightness/data-uw-theme 局部 token 作用域，缩略图零色值字面量。
 */

const SEGMENTED_OPTIONS: Array<{ value: "light" | "dark" | "system"; label: string }> = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

/** 保存失败回滚（store 即时生效语义的唯一回退路径）。 */
function applySelection(next: AppearanceSelection, previous: AppearanceSelection, onError: () => void): void {
  appearanceStore.set(next);
  const save = window.uwork.settings.setAppearance;
  if (save === undefined) return;
  void save(next).catch(() => {
    appearanceStore.set(previous);
    onError();
  });
}

/** 主题卡缩略图：局部 data 属性作用域内用 token 画迷你外壳（侧栏/内容/动作点/壁纸）。 */
function ThemeThumb({ meta }: { meta: ThemeMeta }) {
  // style-dynamic：壁纸 URL 来自注册表数据（内置打包资产，非远程）
  const wallpaperStyle = { backgroundImage: `url(${meta.wallpaper})` };
  return (
    <span
      className="uw-appearance-thumb"
      data-uw-brightness={meta.brightness}
      data-uw-theme={meta.id}
      aria-hidden="true"
    >
      <i className="uw-appearance-thumb-sidebar" />
      <b className="uw-appearance-thumb-content" />
      <em className="uw-appearance-thumb-accent" />
      {meta.wallpaper !== null && (
        <span className="uw-appearance-thumb-wallpaper" style={wallpaperStyle} />
      )}
    </span>
  );
}

export function AppearanceGallery() {
  const current = useAppearanceSelection();
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onWallpaper = current !== "light" && current !== "dark" && current !== "system";

  const choose = (next: AppearanceSelection) => {
    if (next === current) return;
    applySelection(next, current, () => message.error("外观保存失败，请稍后重试"));
  };

  // 方向键在六张主题卡间移动且选中跟随焦点；Home/End 跳首尾（roving tabindex 单一停靠点）
  const cards: ThemeMeta[] = [...defaultThemes(), ...wallpaperThemes()];
  const onKeyDown = (event: React.KeyboardEvent) => {
    const index = cards.findIndex((meta) => meta.id === current);
    let next = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      next = (index + 1) % cards.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      next = (index - 1 + cards.length) % cards.length;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = cards.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    itemRefs.current[next]?.focus();
    choose(cards[next]!.id);
  };

  const renderCard = (meta: ThemeMeta, index: number) => {
    const selected = current === meta.id;
    // roving tabindex 停靠点＝选中卡；当前为跟随系统（无选中卡）时落首卡
    const stop = selected || (index === 0 && current === "system");
    return (
      <button key={meta.id} type="button" role="radio"
        ref={(node) => { itemRefs.current[index] = node; }}
        tabIndex={stop ? 0 : -1}
        aria-label={`${meta.name}主题`} aria-checked={selected}
        className={`uw-appearance-card${selected ? " uw-appearance-card-selected" : ""}`}
        onClick={() => choose(meta.id)}>
        <ThemeThumb meta={meta} />
        <span className="uw-appearance-card-name">{meta.name}</span>
        {selected && <CheckOutlined />}
      </button>
    );
  };

  return (
    <div className="uw-appearance-gallery">
      <div className="uw-appearance-follow" role="group" aria-label="默认明度">
        <Tooltip title={onWallpaper ? "跟随系统仅适用于默认外观" : undefined}>
          {/* 跟随系统只适用于默认浅/深；壁纸主题下整组分段禁用并提示 */}
          <Segmented
            aria-label="跟随系统"
            options={SEGMENTED_OPTIONS}
            value={onWallpaper ? undefined : (current === "system" ? "system" : current)}
            disabled={onWallpaper}
            onChange={(value) => choose(value as AppearanceSelection)}
          />
        </Tooltip>
        {onWallpaper && <span className="uw-appearance-follow-hint">跟随系统仅适用于默认外观</span>}
      </div>
      <div className="uw-appearance-section" role="radiogroup" aria-label="默认外观" onKeyDown={onKeyDown}>
        <div className="uw-appearance-section-title">默认外观</div>
        <div className="uw-appearance-grid">
          {cards.slice(0, defaultThemes().length).map(renderCard)}
        </div>
      </div>
      <div className="uw-appearance-section" role="radiogroup" aria-label="壁纸主题" onKeyDown={onKeyDown}>
        <div className="uw-appearance-section-title">壁纸主题</div>
        <div className="uw-appearance-grid">
          {cards.slice(defaultThemes().length).map((meta, index) => renderCard(meta, index + defaultThemes().length))}
        </div>
      </div>
    </div>
  );
}
