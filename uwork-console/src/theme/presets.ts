// 主题预设基参数（console-ui.md §3.6）：改基参数即经官方派生算法重生成协调全套，可运行时切换。
// 仍走 AntD token 单源（ConfigProvider theme），不是第二套主题系统。

export interface UiPreset {
  /** 主色种子（generate() 重生成主色阶 0–9） */
  primarySeed: string;
  successSeed: string;
  warningSeed: string;
  errorSeed: string;
  /** 控件圆角档（浮层 8 / 标签 4 随 borderRadiusLG/SM 派生） */
  radius: number;
  /** 中性预设名（graphite，浅/深两套 map token） */
  neutralPreset: 'graphite';
}

/** 默认预设：深海蓝主色 + graphite 微冷中性（console-ui.md §1 视觉方向）。 */
export const deepSeaGraphite: UiPreset = {
  primarySeed: '#1F4FA6',
  successSeed: '#047857',
  warningSeed: '#B45309',
  errorSeed: '#DC2626',
  radius: 6,
  neutralPreset: 'graphite',
};

export default deepSeaGraphite;
