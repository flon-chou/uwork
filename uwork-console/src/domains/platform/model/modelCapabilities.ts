// 渠道模型能力标签选项：运营在「已添加模型」行内标注，仅列表展示，不参与路由与计费。

import type {ModelCapability} from '@/api/model';

export interface ModelCapabilityOption {
  value: ModelCapability;
  label: string;
}

export const MODEL_CAPABILITY_OPTIONS: ModelCapabilityOption[] = [
  {value: 'text', label: '文本模型'},
  {value: 'thinking', label: '深度思考'},
  {value: 'multimodal', label: '多模态模型'},
  {value: 'embedding', label: '向量模型'},
  {value: 'rerank', label: '重排模型'},
  {value: 'speech', label: '语音模型'},
  {value: 'image', label: '图像模型'},
  {value: 'video', label: '视频模型'},
];
