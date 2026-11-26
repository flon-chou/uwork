import {Card, Col, Row, theme} from 'antd';
import type {KeyboardEvent} from 'react';
import type {ChannelPreset} from '@/api/model';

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
  const choices = [
    ...presets.map(preset => ({
      provider: preset.provider,
      label: preset.label,
      description: preset.thinking,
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
                title={choice.label}
                description={
                  <span style={{color: token.colorTextSecondary}}>{choice.description}</span>
                }
              />
            </Card>
          </Col>
        );
      })}
    </Row>
  );
}
