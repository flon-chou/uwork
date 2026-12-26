import {Grid, Menu, Segmented, theme} from 'antd';
import {useEffect, useRef, useState} from 'react';
import {Outlet, useLocation, useNavigate} from 'react-router';
import PageHeader from '@/components/PageHeader';
import {SettingsFooterContext} from '@/domains/platform/settings/SaveBar';
import {useThemeMode} from '@/theme/ThemeProvider';

const SECTIONS = [
  {label: '登录与注册', path: '/ops/settings/auth'},
  {label: '邮件服务', path: '/ops/settings/mail'},
  {label: '计费设置', path: '/ops/settings/billing'},
  {label: '默认模型', path: '/ops/settings/model-defaults'},
] as const;

export default function SystemSettingsPage() {
  const {token} = theme.useToken();
  const screens = Grid.useBreakpoint();
  const compact = !screens.md;
  const location = useLocation();
  const navigate = useNavigate();
  const currentPath = location.pathname.replace(/\/+$/, '') || '/';
  // 深色分节导航用 dark token 选中对（O7）：明度由 ThemeProvider 统一解析
  const {resolved} = useThemeMode();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // 页脚挂载点先建节点再挂入布局，保存条一次渲染即入页脚（不经历页内吸底闪动）
  const [footerEl] = useState<HTMLDivElement>(() => document.createElement('div'));

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [currentPath]);

  const attachFooter = (node: HTMLDivElement | null) => {
    if (node && footerEl.parentElement !== node) {
      node.appendChild(footerEl);
    }
  };

  const scrollStyle = {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflowY: 'auto' as const,
    overscrollBehavior: 'contain' as const,
    scrollbarGutter: 'stable' as const,
    paddingBottom: token.paddingLG,
  };

  const sectionNavWidth = token.controlHeightLG * 5;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        // 抵消 AdminLayout Content 的 24 内边距：分节内容区自管滚动，页脚贴住视口底边
        height: `calc(100% + ${2 * token.paddingLG}px)`,
        margin: -token.paddingLG,
        overflow: 'hidden',
        background: token.colorBgLayout,
      }}>
      <div style={{flex: 'none', padding: `${token.paddingLG}px ${token.paddingLG}px 0`}}>
        <PageHeader title="系统设置" description="登录注册与平台服务的配置" />
      </div>
      <SettingsFooterContext.Provider value={footerEl}>
        {compact ? (
          <>
            <div style={{flex: 'none', paddingInline: token.paddingLG}}>
              <Segmented
                aria-label="系统设置移动导航"
                value={currentPath}
                onChange={path => navigate(path)}
                options={SECTIONS.map(section => ({label: section.label, value: section.path}))}
                style={{width: '100%'}}
              />
            </div>
            <div ref={scrollRef} style={{...scrollStyle, paddingInline: token.paddingLG}}>
              <Outlet />
            </div>
            <div ref={attachFooter} style={{flex: 'none'}} />
          </>
        ) : (
          <div style={{
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            display: 'flex',
            gap: token.marginLG,
            paddingInline: token.paddingLG,
          }}>
            <nav aria-label="系统设置分节" style={{width: sectionNavWidth, flex: `0 0 ${sectionNavWidth}px`}}>
              <Menu
                mode="inline"
                theme={resolved === 'dark' ? 'dark' : 'light'}
                selectedKeys={[currentPath]}
                onClick={({key}) => navigate(key)}
                items={SECTIONS.map(section => ({key: section.path, label: section.label}))}
              />
            </nav>
            <div style={{flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column'}}>
              <div ref={scrollRef} style={scrollStyle}>
                <Outlet />
              </div>
              <div ref={attachFooter} style={{flex: 'none'}} />
            </div>
          </div>
        )}
      </SettingsFooterContext.Provider>
    </div>
  );
}
