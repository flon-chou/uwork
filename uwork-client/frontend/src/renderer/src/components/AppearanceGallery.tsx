import { useRef, type ReactNode } from "react";
import { CheckOutlined } from "@ant-design/icons";
import { Segmented, message } from "antd";
import { appearanceStore, useAppearanceFontSize, useAppearanceSelection } from "../appearanceStore";
import { themeById, wallpaperThemes, type ThemeMeta } from "../theme/registry";
import {
  APPEARANCE_FONT_SIZES,
  type AppearanceFontSize,
  type AppearanceSelection,
} from "../../../shared/appearance";

/**
 * 主题库画廊（US-CLI-70；2026-12-02 六轮反馈参考 WorkDeck 弹窗重排）：「基础」区三卡
 * （浅色/深色/跟随系统——跟随系统为左浅右深分裂预览卡，不再用分段控件）＋「壁纸」区四卡
 * （壁纸预览图＋名称＋副标题）＋「字体大小」三档分段。切换语义＝选哪个立即应用哪个，
 * 持久化失败回滚并提示；方向键/Home/End 主题卡间移动且选中跟随焦点（roving tabindex）。
 * 主题卡自带 data-uw-brightness/data-uw-theme 局部 token 作用域，缩略图零色值字面量。
 */

const BASE_CARDS: Array<{ id: AppearanceSelection; name: string; desc: string }> = [
  { id: "light", name: "浅色", desc: "明亮界面" },
  { id: "dark", name: "深色", desc: "暗色界面" },
  { id: "system", name: "跟随系统", desc: "随系统明暗切换" },
];

const FONT_LABELS: Record<AppearanceFontSize, string> = {
  small: "小",
  standard: "标准",
  large: "大",
};

const FONT_OPTIONS = APPEARANCE_FONT_SIZES.map((value) => ({ value, label: FONT_LABELS[value] }));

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

/** 字号保存失败回滚（与外观选择同机制）。 */
function applyFontSize(next: AppearanceFontSize, previous: AppearanceFontSize, onError: () => void): void {
  appearanceStore.setFontSize(next);
  const save = window.uwork.settings.setFontSize;
  if (save === undefined) return;
  void save(next).catch(() => {
    appearanceStore.setFontSize(previous);
    onError();
  });
}

/** 默认主题缩略图：局部 data 属性作用域内用 token 画迷你外壳（侧栏/内容/动作点）。 */
function ShellThumb({ meta }: { meta: ThemeMeta }) {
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
    </span>
  );
}

/** 跟随系统缩略图：左浅右深分裂预览（两半各自局部明度作用域）。 */
function SplitThumb() {
  return (
    <span className="uw-appearance-thumb uw-appearance-thumb-split" aria-hidden="true">
      <span className="uw-appearance-thumb-half" data-uw-brightness="light">
        <i className="uw-appearance-thumb-sidebar" />
        <b className="uw-appearance-thumb-content" />
      </span>
      <span className="uw-appearance-thumb-half" data-uw-brightness="dark">
        <i className="uw-appearance-thumb-sidebar" />
        <b className="uw-appearance-thumb-content" />
      </span>
    </span>
  );
}

/** 壁纸卡缩略图：注册表内置资产整图预览（style-dynamic：内置打包资产，非远程）。 */
function WallpaperThumb({ meta }: { meta: ThemeMeta }) {
  return (
    <span
      className="uw-appearance-thumb-wallpaper"
      // style-dynamic：壁纸 URL 来自注册表数据（内置打包资产，非远程）
      style={{ backgroundImage: `url(${meta.wallpaper ?? ""})` }}
      aria-hidden="true"
    />
  );
}

interface GalleryCardProps {
  id: AppearanceSelection;
  name: string;
  desc: string;
  thumb: ReactNode;
  selected: boolean;
  stop: boolean;
  index: number;
  refs: Array<HTMLButtonElement | null>;
  onChoose: (next: AppearanceSelection) => void;
}

function GalleryCard({ id, name, desc, thumb, selected, stop, index, refs, onChoose }: GalleryCardProps) {
  return (
    <button type="button" role="radio"
      ref={(node) => { refs[index] = node; }}
      tabIndex={stop ? 0 : -1}
      aria-label={`${name}主题`} aria-checked={selected}
      className={`uw-appearance-card${selected ? " uw-appearance-card-selected" : ""}`}
      onClick={() => onChoose(id)}>
      {thumb}
      <span className="uw-appearance-card-name">{name}</span>
      <span className="uw-appearance-card-desc">{desc}</span>
      {selected && <CheckOutlined className="uw-appearance-card-check" />}
    </button>
  );
}

export function AppearanceGallery() {
  const current = useAppearanceSelection();
  const fontSize = useAppearanceFontSize();
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const cards: Array<{ id: AppearanceSelection; name: string; desc: string; meta: ThemeMeta | null }> = [
    ...BASE_CARDS.map((card) => ({
      ...card,
      meta: card.id === "system" ? null : themeById(card.id as Exclude<AppearanceSelection, "system">),
    })),
    ...wallpaperThemes().map((meta) => ({ id: meta.id as AppearanceSelection, name: meta.name, desc: "壁纸插画", meta })),
  ];

  const choose = (next: AppearanceSelection) => {
    if (next === current) return;
    applySelection(next, current, () => message.error("外观保存失败，请稍后重试"));
  };
  const chooseFont = (next: AppearanceFontSize) => {
    if (next === fontSize) return;
    applyFontSize(next, fontSize, () => message.error("字体大小保存失败，请稍后重试"));
  };

  // 方向键在七张主题卡间移动且选中跟随焦点；Home/End 跳首尾（roving tabindex 单一停靠点）
  const onKeyDown = (event: React.KeyboardEvent) => {
    const index = cards.findIndex((card) => card.id === current);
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

  const renderCard = (card: (typeof cards)[number], index: number) => {
    const selected = current === card.id;
    // roving tabindex 停靠点＝选中卡；当前为跟随系统时落系统卡自身
    const stop = selected || (card.id === "system" && current === "system");
    const thumb = card.meta === null
      ? <SplitThumb />
      : card.meta.kind === "wallpaper"
        ? <WallpaperThumb meta={card.meta} />
        : <ShellThumb meta={card.meta} />;
    return (
      <GalleryCard key={card.id} id={card.id} name={card.name} desc={card.desc} thumb={thumb}
        selected={selected} stop={stop} index={index} refs={itemRefs.current} onChoose={choose} />
    );
  };

  return (
    <div className="uw-appearance-gallery">
      <div className="uw-appearance-section" role="radiogroup" aria-label="基础" onKeyDown={onKeyDown}>
        <div className="uw-appearance-section-title">基础</div>
        <div className="uw-appearance-grid">
          {cards.slice(0, BASE_CARDS.length).map(renderCard)}
        </div>
      </div>
      <div className="uw-appearance-section" role="radiogroup" aria-label="壁纸" onKeyDown={onKeyDown}>
        <div className="uw-appearance-section-title">壁纸</div>
        <div className="uw-appearance-grid">
          {cards.slice(BASE_CARDS.length).map((card, index) => renderCard(card, index + BASE_CARDS.length))}
        </div>
      </div>
      <div className="uw-appearance-section">
        <div className="uw-appearance-section-title">字体大小</div>
        <Segmented
          aria-label="字体大小"
          options={FONT_OPTIONS}
          value={fontSize}
          onChange={(value) => chooseFont(value as AppearanceFontSize)}
        />
      </div>
    </div>
  );
}