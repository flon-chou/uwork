// 管理端布局（platform.md §1.2 信息架构）：侧栏导航承载阶段 3 各页面入口（Task 4~15 填充）。

import {Layout, Menu, message} from 'antd';
import {Outlet, useLocation, useNavigate} from 'react-router';
import {logout} from '../api/session';

const NAV = [
  {key: '/catalog', label: '目录 · 制品管理'},
  {key: '/experts', label: '专家 · 定义管理'},
  {
    key: '/model',
    label: '模型',
    children: [
      {key: '/model/channels', label: '渠道管理'},
      {key: '/model/overlays', label: '能力与默认档'},
      {key: '/model/prices', label: '价格与倍率'},
      {key: '/model/time-bands', label: '分时计价'},
    ],
  },
  {
    key: '/plan',
    label: '套餐',
    children: [
      {key: '/plan', label: '套餐与版本'},
      {key: '/plan/trial', label: '体验套餐'},
    ],
  },
  {key: '/auth-config', label: '账号与登录 · 登录注册配置'},
  {key: '/accounts', label: '账号 · 运营账号管理（P1）'},
  {key: '/platform/email', label: '平台服务 · 邮件配置'},
  {
    key: '/orgs',
    label: '组织',
    children: [
      {key: '/orgs/migration', label: '组织迁入工具'},
    ],
  },
  {key: '/migration/experts', label: '迁移 · 旧智能体定义导入'},
  {key: '/audit', label: '审计与报表（P1）'},
  {key: '/reconcile', label: '对账看板（US-PLT-16）'},
];

export default function AdminLayout() {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <Layout style={{minHeight: '100vh'}}>
      <Layout.Sider width={230} theme="dark">
        <div style={{color: '#fff', padding: '18px 16px', fontSize: 16, fontWeight: 600}}>
          UWork 管理控制台
        </div>
        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={[location.pathname]}
          defaultOpenKeys={['/model', '/orgs', '/plan']}
          items={NAV}
          onClick={({key}) => navigate(key)}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header
          style={{
            background: '#fff',
            display: 'flex',
            justifyContent: 'flex-end',
            alignItems: 'center',
            paddingInline: 24,
          }}>
          <a
            onClick={() => {
              logout();
              message.success('已退出登录');
            }}>
            退出登录
          </a>
        </Layout.Header>
        <Layout.Content style={{padding: 24}}>
          <Outlet />
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
