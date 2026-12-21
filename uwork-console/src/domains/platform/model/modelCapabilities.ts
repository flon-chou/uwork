// 渠道模型能力标签选项：运营在「已添加模型」行内标注，仅列表展示，不参与路由与计费。

import type {ModelCapability} from '@/api/model';

export interface ModelCapabilityOption {
  value: ModelCapability;
  label: string;
}

export function capabilityText(values: ModelCapability[] | null | undefined) {
  if (values == null) return '上游未提供';
  if (values.length === 0) return '无已知能力';
  return values.map(value => MODEL_CAPABILITY_OPTIONS.find(option => option.value === value)?.label ?? value).join('、');
}

export const MODEL_CAPABILITY_OPTIONS: ModelCapabilityOption[] = [
  {value: 'text', label: '文本模型'},
  {value: 'thinking', label: '深度思考'},
  {value: 'vision', label: '视觉理解'},
  {value: 'omni', label: '全模态'},
  {value: 'speech-recognition', label: '语音识别'},
  {value: 'speech-synthesis', label: '语音合成'},
  {value: 'realtime-voice', label: '实时语音交互'},
  {value: 'image', label: '图像生成'},
  {value: 'video', label: '视频生成'},
  {value: '3d-generation', label: '3D 生成'},
  {value: 'world-model', label: '世界模型'},
  {value: 'audio-understanding', label: '音频理解'},
  {value: 'embedding', label: '向量模型'},
  {value: 'rerank', label: '重排模型'},
];
