import {Tabs} from 'antd';
import {useSearchParams} from 'react-router';
import PageHeader from '@/components/PageHeader';
import {useThemeMode} from '@/theme/ThemeProvider';
import ConnectorPanel from './ConnectorPanel';
import PluginPanel from './PluginPanel';
import SkillPanel from './SkillPanel';
import {CAPABILITY_TABS, isCapabilityTab} from './capabilityMeta';
import '@/theme/market.css';

export default function CapabilityMarketPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const {resolved} = useThemeMode();
  const requested = searchParams.get('tab');
  const activeKey = isCapabilityTab(requested) ? requested : 'plugins';

  return (
    <div className="mk-page" data-mk-theme={resolved}>
      <PageHeader
        title="平台能力市场"
        description="插件、技能与连接器的公共供给管理；上传 zip，解析扫描后发布。"
      />
      <Tabs
        className="mk-tabs"
        activeKey={activeKey}
        destroyOnHidden
        onChange={key => setSearchParams({tab: key}, {replace: true})}
        items={CAPABILITY_TABS.map(item => ({
          key: item.tab,
          label: (
            <span>
              <item.icon aria-hidden="true" /> {item.label}
            </span>
          ),
          children: item.tab === 'plugins'
            ? <PluginPanel />
            : item.tab === 'skills'
              ? <SkillPanel />
              : <ConnectorPanel />,
        }))}
      />
    </div>
  );
}