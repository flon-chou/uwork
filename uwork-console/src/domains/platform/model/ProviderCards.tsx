import {Card, Col, Row, theme} from 'antd';
import type {KeyboardEvent} from 'react';
import type {ChannelPreset} from '@/api/model';
import ModelIcon from '@/components/ModelIcon';

export const CUSTOM_PROVIDER = '__custom__';

export interface ProviderCardsProps {
  value: string | null;
  onChange: (provider: string) => void;
  presets?: ChannelPreset[];
  loading?: boolean;
  disabled?: boolean;
}

export default function ProviderCards({
  value,
  onChange,
  presets = [],
  loading = false,
  disabled = false,
}: ProviderCardsProps) {
  const {token} = theme.useToken();
  // 预设卡片只展示供应商标识与显示名；逐渠道思考参数说明已随透传白名单下线（中继链路重设计 §8）
  const choices: {provider: string; label: string; description?: string; iconUrl?: string | null}[] = [
    ...presets.map(preset => ({
      provider: preset.provider,
      label: preset.label,
      iconUrl: preset.icon_url,
    })),
    {
      provider: CUSTOM_PROVIDER,
      label: '自定义渠道',
      description: '填写供应商标识、API 地址与连接协议',
    },
  ];

  const chooseWithKeyboard = (event: KeyboardEvent<HTMLDivElement>, provider: string) => {
    if (disabled || loading) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onChange(provider);
    }
  };

  return (
    <Row gutter={[token.margin, token.margin]}>
      {choices.map(choice => {
        const selected = value === choice.provider;
        return (
          <Col key={choice.provider} xs={24} sm={12} lg={8}>
            <Card
              size="small"
              hoverable={!disabled && !loading}
              loading={loading}
              role="button"
              tabIndex={disabled || loading ? -1 : 0}
              aria-pressed={selected}
              aria-label={choice.label}
              onClick={() => !disabled && !loading && onChange(choice.provider)}
              onKeyDown={event => chooseWithKeyboard(event, choice.provider)}
              style={{
                borderColor: selected ? token.colorPrimary : token.colorBorderSecondary,
                background: selected ? token.colorPrimaryBg : token.colorBgContainer,
              }}>
              <Card.Meta
                avatar={<ModelIcon iconUrl={choice.iconUrl} size={32} />}
                title={choice.label}
                description={
                  choice.description ? (
                    <span style={{color: token.colorTextSecondary}}>{choice.description}</span>
                  ) : undefined
                }
              />
            </Card>
          </Col>
        );
      })}
    </Row>
  );
}
