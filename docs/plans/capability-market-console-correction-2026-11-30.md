# 管理端能力市场纠偏实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.
>
> 实施方式遵循用户既定偏好：不派生子代理实施；在本会话按 executing-plans 执行，或由用户另开 Qoder 会话执行。

**Goal:** 将平台运营端 `/ops/catalog` 的通用“制品目录”表格改为 `/ops/capability-market` 单入口三 Tab 能力市场，使插件、技能、连接器各自拥有独立卡片列表、创建入口和详情视图。

**Architecture:** 保留现有 `/api/v1/admin/capabilities` 与 `business_capability` 统一存储，只在前端按固定 `kind` 装配三个资源视图。新增共享能力卡片、创建 Modal、详情 Drawer 和通用面板，三个资源面板仅注入类型元数据；版本上传、发布、退役、下架、回滚继续复用既有组件与接口。

**Tech Stack:** React 19、TypeScript 7、Ant Design 6、TanStack Query 5、React Router 8、Vitest 4、Vite 8。

**Spec:**
- `docs/design/console-ui.md` §5.2、§5.5、§7.1、§7.2
- `docs/design/platform.md` §1.1、§1.2、§3.1
- `docs/design/software-design.md` §3.17

## Global Constraints

- 只改 `uwork-console/src/` 的平台运营端；企业端、客户端、服务端、数据库和 Flyway 迁移均不动。
- 新路由唯一为 `/ops/capability-market`；`/ops/catalog` 直接删除，不留兼容别名或重定向。
- 菜单文案为“能力市场”；页内 Tab 固定顺序为“插件 / 技能 / 连接器”，URL 参数为 `?tab=plugins|skills|connectors`。
- 三个 Tab 分别固定查询 `kind=plugin|skill|connector`；不渲染通用类型列、类型下拉或跨类型列表。
- “能力”是三类资源总称；“制品”只用于 zip 包、制品文件、SHA 等文件语义。
- 沿用 UWork 现有主题 token、StatusTag、DetailDrawer、ConfirmChange 和 FormGrid；不全局换主题，不引入新依赖。
- 不虚构后端没有的类别、关键词搜索、来源、健康状态、算子数量、安装量、安全等级、OpenAPI/MCP 注册、Skill 在线编辑器或版本 diff。
- 新增代码与注释使用中文；不得出现 `TODO`、`FIXME`、占位数据或静态假接口。
- 每个行为任务先写失败测试，再实现；简单展示胶水不单独堆测试，优先覆盖路由、固定 `kind` 请求、创建载荷、详情操作和概览导航。
- 未获用户显式提交授权不得执行 `git commit`；计划中的提交步骤统一先请求授权，获授权后用 Conventional Commits。
- 完整 `make guardrails` 当前存在既有报告附件断链；执行时须区分本次新增问题与既有问题，不擅自修改 `docs/reports/` 或 `assets/`。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `uwork-console/src/api/catalog.ts` | 能力类型、分页查询参数与既有 API 封装 |
| `uwork-console/src/domains/platform/capability/capabilityMeta.ts` | Tab、kind、中文名与类型色映射 |
| `uwork-console/src/domains/platform/capability/CapabilityCards.tsx` | 能力卡片与首位虚线新建卡 |
| `uwork-console/src/domains/platform/capability/CapabilityCreateModal.tsx` | 固定类型的草稿创建表单 |
| `uwork-console/src/domains/platform/capability/CapabilityDetailDrawer.tsx` | 能力摘要、版本表与既有版本操作 |
| `uwork-console/src/domains/platform/capability/CapabilityPanel.tsx` | 固定 kind 的查询、筛选、分页、卡片与操作编排 |
| `uwork-console/src/domains/platform/capability/PluginPanel.tsx` | 插件视图薄装配 |
| `uwork-console/src/domains/platform/capability/SkillPanel.tsx` | 技能视图薄装配 |
| `uwork-console/src/domains/platform/capability/ConnectorPanel.tsx` | 连接器视图薄装配 |
| `uwork-console/src/domains/platform/capability/CapabilityMarketPage.tsx` | 单入口三 Tab 页面壳 |
| `uwork-console/src/domains/platform/capability/__tests__/*.test.tsx` | 能力市场行为测试 |
| `uwork-console/src/domains/platform/catalog/VersionUploadWizard.tsx` | 增加可选类型标题，其余流程复用 |
| `uwork-console/src/layout/AdminLayout.tsx` | 菜单与面包屑入口 |
| `uwork-console/src/App.tsx` | 新路由与懒加载 |
| `uwork-console/src/domains/platform/overview/OverviewPage.tsx` | 能力文案、Tab 深链与待办类型 |
| `uwork-console/src/__tests__/routing.test.tsx` | 菜单、路由与旧路由删除测试 |
| `uwork-console/src/domains/platform/overview/__tests__/OverviewPage.test.tsx` | 概览文案与导航测试 |
| `uwork-console/src/domains/platform/catalog/CapabilitiesPage.tsx` | 新页面验收后删除 |
| `uwork-console/src/domains/platform/catalog/__tests__/CapabilitiesPage.test.tsx` | 拆分保留版本操作测试后删除 |

---

### Task 1: 扩展能力查询分页并登记类型元数据

**Files:**
- Modify: `uwork-console/src/api/catalog.ts:1-55`
- Modify: `uwork-console/src/domains/platform/catalog/CapabilitiesPage.tsx:8-26`（过渡期类型收敛，Task 7 删除）
- Create: `uwork-console/src/domains/platform/capability/capabilityMeta.ts`
- Test: `uwork-console/src/api/__tests__/catalog.test.ts`

**Interfaces:**
- Produces: `CapabilityKind = 'skill' | 'connector' | 'plugin'`、`CapabilityStatus = 'draft' | 'published' | 'retired'`。
- Produces: `listCapabilities(kind?, status?, page = 0, size = 20): Promise<CapabilityList>`。
- Produces: `CAPABILITY_TABS`、`CapabilityTab`、`isCapabilityTab(value)`、`capabilityTab(kind)`、`capabilityMeta(kind)`。

- [x] **Step 1: 写查询参数失败测试**

```ts
import {afterEach, describe, expect, it, vi} from 'vitest';
import {listCapabilities} from '../catalog';

afterEach(() => vi.unstubAllGlobals());

describe('listCapabilities', () => {
  it('按类型、状态和页码生成管理端查询', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({items: [], page: 2, size: 50, total: 0}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    ));
    vi.stubGlobal('fetch', fetchMock);

    await listCapabilities('skill', 'draft', 2, 50);

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities?kind=skill&status=draft&page=2&size=50',
      expect.objectContaining({method: 'GET'}),
    );
  });

  it('默认查询不附加无意义分页参数', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({items: [], page: 0, size: 20, total: 0}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    ));
    vi.stubGlobal('fetch', fetchMock);

    await listCapabilities();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities',
      expect.objectContaining({method: 'GET'}),
    );
  });
});
```

- [x] **Step 2: 运行测试确认失败**

Run: `cd uwork-console && pnpm vitest run src/api/__tests__/catalog.test.ts`
Expected: FAIL，当前 `listCapabilities` 不接受页码且类型为宽泛 `string`。

- [x] **Step 3: 实现 API 类型与分页**

将 `Capability.kind` 收敛为 `CapabilityKind`，`Capability.status` 收敛为 `CapabilityStatus`，并把列表函数改为：

```ts
export type CapabilityKind = 'skill' | 'connector' | 'plugin';
export type CapabilityStatus = 'draft' | 'published' | 'retired';

export function listCapabilities(
  kind?: CapabilityKind,
  status?: CapabilityStatus,
  page = 0,
  size = 20,
): Promise<CapabilityList> {
  const params = new URLSearchParams();
  if (kind) params.set('kind', kind);
  if (status) params.set('status', status);
  if (page > 0) params.set('page', String(page));
  if (size !== 20) params.set('size', String(size));
  const query = params.toString();
  return request<CapabilityList>(`/api/v1/admin/capabilities${query ? '?' + query : ''}`);
}
```

`createCapability` 的 `kind` 同步改为 `CapabilityKind`。文件头注释改为“能力管理面 API”；错误文案中的“制品”保留，因为它描述 zip 文件。

为避免 Task 1–6 过渡期类型检查失败，`CapabilitiesPage.tsx` 的 `kind/status` state 与 `submitCreate.values.kind` 同步改为 `CapabilityKind | undefined`、`CapabilityStatus | undefined`、`CapabilityKind`；两个 Select 的 `onChange` 分别断言为对应类型。该旧页只在 Task 7 删除。

- [x] **Step 4: 新增类型元数据**

```ts
import type {CapabilityKind} from '@/api/catalog';

export type CapabilityTab = 'plugins' | 'skills' | 'connectors';

export const CAPABILITY_TABS: ReadonlyArray<{
  tab: CapabilityTab;
  kind: CapabilityKind;
  label: string;
  createLabel: string;
  color: 'orange' | 'blue' | 'cyan';
}> = [
  {tab: 'plugins', kind: 'plugin', label: '插件', createLabel: '新建插件', color: 'orange'},
  {tab: 'skills', kind: 'skill', label: '技能', createLabel: '新建技能', color: 'blue'},
  {tab: 'connectors', kind: 'connector', label: '连接器', createLabel: '新建连接器', color: 'cyan'},
];

export function isCapabilityTab(value: string | null): value is CapabilityTab {
  return CAPABILITY_TABS.some(item => item.tab === value);
}

export function capabilityTab(kind: CapabilityKind): CapabilityTab {
  return CAPABILITY_TABS.find(item => item.kind === kind)!.tab;
}

export function capabilityMeta(kind: CapabilityKind) {
  return CAPABILITY_TABS.find(item => item.kind === kind)!;
}
```

- [x] **Step 5: 运行测试与类型检查**

Run: `cd uwork-console && pnpm vitest run src/api/__tests__/catalog.test.ts && pnpm typecheck`
Expected: PASS；既有 `listCapabilities()` 调用保持兼容。

- [x] **Step 6: 请求提交授权**

验证通过后，询问用户是否提交本任务；未授权不提交。

---

### Task 2: 实现 AgentCore 风格能力卡片与新建卡

**Files:**
- Create: `uwork-console/src/domains/platform/capability/CapabilityCards.tsx`
- Test: `uwork-console/src/domains/platform/capability/__tests__/CapabilityCards.test.tsx`

**Interfaces:**
- Consumes: `Capability`、`CapabilityVersion`、`capabilityMeta`。
- Produces: `CapabilityCard({capability, onOpen, onUpload})`、`CapabilityNewCard({kind, onClick})`、`latestCapabilityVersion(capability)`。

- [x] **Step 1: 写卡片行为失败测试**

```tsx
import {render, screen} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import type {Capability} from '@/api/catalog';
import {CapabilityCard, CapabilityNewCard} from '../CapabilityCards';

const capability: Capability = {
  capability_id: 'cap-plugin',
  kind: 'plugin',
  publisher: '平台',
  display_name: '档案整理插件',
  summary: '组合文档解析与归档技能',
  status: 'published',
  versions: [{
    id: 'v1',
    capability_id: 'cap-plugin',
    version: '1.2.0',
    archive_sha256: 'a'.repeat(64),
    archive_url: 'cap-plugin/1.2.0/a.zip',
    signature: 'sig',
    status: 'published',
    published_at: '2026-11-30T00:00:00Z',
  }],
};

describe('CapabilityCards', () => {
  it('卡片展示真实版本与摘要，并打开详情', async () => {
    const onOpen = vi.fn();
    render(<CapabilityCard capability={capability} onOpen={onOpen} onUpload={vi.fn()} />);

    expect(screen.getByText('档案整理插件')).toBeInTheDocument();
    expect(screen.getByText('v1.2.0')).toBeInTheDocument();
    expect(screen.getByText('组合文档解析与归档技能')).toBeInTheDocument();
    await userEvent.click(screen.getByText('档案整理插件'));
    expect(onOpen).toHaveBeenCalledWith(capability);
  });

  it('上传按钮不触发卡片详情', async () => {
    const onOpen = vi.fn();
    const onUpload = vi.fn();
    render(<CapabilityCard capability={capability} onOpen={onOpen} onUpload={onUpload} />);

    await userEvent.click(screen.getByRole('button', {name: '上传新版本'}));
    expect(onUpload).toHaveBeenCalledWith(capability);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('新建卡使用固定类型文案', async () => {
    const onClick = vi.fn();
    render(<CapabilityNewCard kind="connector" onClick={onClick} />);

    await userEvent.click(screen.getByRole('button', {name: /新建连接器/}));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
```

- [x] **Step 2: 运行测试确认失败**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/capability/__tests__/CapabilityCards.test.tsx`
Expected: FAIL，模块不存在。

- [x] **Step 3: 实现卡片**

```tsx
import {Button, Card, Flex, Tag, Typography, theme} from 'antd';
import type {MouseEvent} from 'react';
import type {Capability, CapabilityKind, CapabilityVersion} from '@/api/catalog';
import StatusTag from '@/components/StatusTag';
import {capabilityMeta} from './capabilityMeta';

export function latestCapabilityVersion(capability: Capability): CapabilityVersion | undefined {
  const versions = capability.versions ?? [];
  return versions.find(version => version.status === 'published')
    ?? versions.find(version => version.status === 'draft')
    ?? versions[0];
}

export function CapabilityCard({
  capability,
  onOpen,
  onUpload,
}: {
  capability: Capability;
  onOpen: (capability: Capability) => void;
  onUpload: (capability: Capability) => void;
}) {
  const {token} = theme.useToken();
  const meta = capabilityMeta(capability.kind);
  const latest = latestCapabilityVersion(capability);
  const stopAndUpload = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onUpload(capability);
  };

  return (
    <Card
      hoverable
      onClick={() => onOpen(capability)}
      styles={{body: {display: 'flex', flexDirection: 'column', gap: token.marginSM}}}>
      <Flex align="flex-start" justify="space-between" gap={token.marginSM}>
        <Flex vertical gap={token.marginXS} style={{minWidth: 0}}>
          <Flex align="center" gap={token.marginXS}>
            <Tag color={meta.color}>{meta.label}</Tag>
            <StatusTag status={capability.status} />
          </Flex>
          <Typography.Title level={5} ellipsis style={{margin: 0}}>
            {capability.display_name}
          </Typography.Title>
          <Typography.Text type="secondary">发布者：{capability.publisher}</Typography.Text>
        </Flex>
        {latest && <Tag style={{marginInlineEnd: 0}}>v{latest.version}</Tag>}
      </Flex>
      <Typography.Paragraph
        type="secondary"
        ellipsis={{rows: 2, tooltip: capability.summary ?? undefined}}
        style={{margin: 0, minHeight: 44}}>
        {capability.summary ?? '暂无摘要'}
      </Typography.Paragraph>
      <Flex justify="space-between" align="center" gap={token.marginSM}>
        <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
          {latest ? `当前版本 ${latest.version}` : '尚未上传版本'}
        </Typography.Text>
        <Flex gap={token.marginXS}>
          <Button
            type="link"
            size="small"
            onClick={event => {
              event.stopPropagation();
              onOpen(capability);
            }}>
            详情
          </Button>
          <Button type="link" size="small" onClick={stopAndUpload}>上传新版本</Button>
        </Flex>
      </Flex>
    </Card>
  );
}

export function CapabilityNewCard({kind, onClick}: {kind: CapabilityKind; onClick: () => void}) {
  const {token} = theme.useToken();
  const meta = capabilityMeta(kind);
  return (
    <Button
      block
      type="dashed"
      onClick={onClick}
      style={{
        height: 'auto',
        aspectRatio: '16 / 9',
        borderRadius: token.borderRadiusLG,
        borderStyle: 'dashed',
      }}>
      <Flex vertical align="center" justify="center" gap={token.marginSM}>
        <Typography.Title level={3} style={{margin: 0}}>+</Typography.Title>
        <Typography.Text strong>{meta.createLabel}</Typography.Text>
        <Typography.Text type="secondary">创建草稿后上传 zip 版本</Typography.Text>
      </Flex>
    </Button>
  );
}
```

卡片网格由面板使用 `repeat(auto-fill, minmax(min(300px, 100%), 1fr))`；间距只取 `token.marginMD`。

- [x] **Step 4: 运行测试与类型检查**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/capability/__tests__/CapabilityCards.test.tsx && pnpm typecheck`
Expected: PASS。

- [x] **Step 5: 请求提交授权**

验证通过后，询问用户是否提交本任务；未授权不提交。

---

### Task 3: 实现固定类型创建与能力详情 Drawer

**Files:**
- Create: `uwork-console/src/domains/platform/capability/CapabilityCreateModal.tsx`
- Create: `uwork-console/src/domains/platform/capability/CapabilityDetailDrawer.tsx`
- Modify: `uwork-console/src/domains/platform/catalog/VersionUploadWizard.tsx:14-77`
- Test: `uwork-console/src/domains/platform/capability/__tests__/CapabilityFlows.test.tsx`

**Interfaces:**
- Produces: `CapabilityCreateModal({kind, open, onClose, onCreated})`。
- Produces: `CapabilityDetailDrawer({capability, open, onClose, onChanged, onUpload})`。
- Modifies: `VersionUploadWizard` 新增 `kindLabel?: string`，默认“能力”。

- [x] **Step 1: 写创建与详情失败测试**

```tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import type {Capability} from '@/api/catalog';
import {CapabilityCreateModal} from '../CapabilityCreateModal';
import {CapabilityDetailDrawer} from '../CapabilityDetailDrawer';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const capability: Capability = {
  capability_id: 'cap-skill',
  kind: 'skill',
  publisher: '平台',
  display_name: '公文校对技能',
  summary: '检查公文格式与用语',
  status: 'published',
  versions: [],
};

describe('能力创建与详情', () => {
  it('创建请求固定携带当前 Tab 类型', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {
      capability_id: 'cap-new',
      kind: 'connector',
      publisher: '平台',
      display_name: '档案系统连接器',
      status: 'draft',
    }));
    vi.stubGlobal('fetch', fetchMock);
    const onCreated = vi.fn();
    render(
      <CapabilityCreateModal
        kind="connector"
        open
        onClose={vi.fn()}
        onCreated={onCreated}
      />,
    );

    expect(screen.queryByLabelText('类型')).toBeNull();
    await userEvent.type(screen.getByLabelText('名称'), '档案系统连接器');
    await userEvent.type(screen.getByLabelText('发布者'), '平台');
    await userEvent.click(screen.getByRole('button', {name: '创建'}));

    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    const [, init] = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toMatchObject({
      kind: 'connector',
      display_name: '档案系统连接器',
      publisher: '平台',
    });
  });

  it('创建失败时保持弹层并显示脱敏错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(400, {
      status: 400,
      code: 'CAPABILITY_MANIFEST_INVALID',
      detail: '名称不合法',
    })));
    const onCreated = vi.fn();
    render(
      <CapabilityCreateModal
        kind="plugin"
        open
        onClose={vi.fn()}
        onCreated={onCreated}
      />,
    );

    await userEvent.type(screen.getByLabelText('名称'), '测试插件');
    await userEvent.type(screen.getByLabelText('发布者'), '平台');
    await userEvent.click(screen.getByRole('button', {name: '创建'}));

    expect(await screen.findByText(/名称不合法/)).toBeInTheDocument();
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('详情 Drawer 展示版本表与上传入口', async () => {
    const onUpload = vi.fn();
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={client}>
        <CapabilityDetailDrawer
          capability={capability}
          open
          onClose={vi.fn()}
          onChanged={vi.fn()}
          onUpload={onUpload}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText('公文校对技能')).toBeInTheDocument();
    expect(screen.getByText('cap-skill')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '上传新版本'}));
    expect(onUpload).toHaveBeenCalledWith(capability);
  });
});
```

- [x] **Step 2: 运行测试确认失败**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/capability/__tests__/CapabilityFlows.test.tsx`
Expected: FAIL，两个组件不存在。

- [x] **Step 3: 实现创建 Modal**

```tsx
import {App, Button, Form, Input, Modal} from 'antd';
import {useState} from 'react';
import {createCapability, type Capability, type CapabilityKind} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import {FormGrid, FormGridFull} from '@/components/FormGrid';
import {capabilityMeta} from './capabilityMeta';

export default function CapabilityCreateModal({
  kind,
  open,
  onClose,
  onCreated,
}: {
  kind: CapabilityKind;
  open: boolean;
  onClose: () => void;
  onCreated: (capability: Capability) => void | Promise<void>;
}) {
  const {message} = App.useApp();
  const [busy, setBusy] = useState(false);
  const meta = capabilityMeta(kind);

  const submit = async (values: {publisher: string; display_name: string; summary?: string}) => {
    setBusy(true);
    try {
      const created = await createCapability({kind, ...values});
      message.success(`${meta.label}草稿已创建`);
      onClose();
      await onCreated(created);
    } catch (cause) {
      const failure = formatApiError(cause, '创建失败，请重试');
      message.error(`${failure.detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`${meta.createLabel}（草稿）`}
      footer={null}
      onCancel={onClose}
      destroyOnHidden>
      <Form layout="vertical" onFinish={submit} disabled={busy}>
        <FormGrid>
          <Form.Item name="display_name" label="名称" rules={[{required: true, message: '请输入名称'}]}>
            <Input />
          </Form.Item>
          <Form.Item name="publisher" label="发布者" rules={[{required: true, message: '请输入发布者'}]}>
            <Input />
          </Form.Item>
        </FormGrid>
        <FormGrid>
          <FormGridFull>
            <Form.Item name="summary" label="摘要">
              <Input.TextArea rows={2} />
            </Form.Item>
          </FormGridFull>
        </FormGrid>
        <Button type="primary" htmlType="submit" loading={busy}>创建</Button>
      </Form>
    </Modal>
  );
}
```

- [x] **Step 4: 实现详情 Drawer**

```tsx
import {Button, Descriptions, Space, Table, Typography} from 'antd';
import type {Capability} from '@/api/catalog';
import DetailDrawer from '@/components/DetailDrawer';
import StatusTag from '@/components/StatusTag';
import {CapabilityActions, VersionActions} from '../catalog/VersionActions';
import {capabilityMeta} from './capabilityMeta';

export default function CapabilityDetailDrawer({
  capability,
  open,
  onClose,
  onChanged,
  onUpload,
}: {
  capability: Capability | null;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  onUpload: (capability: Capability) => void;
}) {
  if (!capability) return null;
  const meta = capabilityMeta(capability.kind);
  return (
    <DetailDrawer
      open={open}
      title={`${meta.label}详情 · ${capability.display_name}`}
      onClose={onClose}
      width={720}
      footer={
        <Space>
          <Button onClick={() => onUpload(capability)}>上传新版本</Button>
          <CapabilityActions capability={capability} onChanged={onChanged} />
        </Space>
      }>
      <Descriptions column={2} size="small" items={[
        {key: 'name', label: '名称', children: capability.display_name},
        {key: 'kind', label: '类型', children: meta.label},
        {key: 'publisher', label: '发布者', children: capability.publisher},
        {key: 'status', label: '状态', children: <StatusTag status={capability.status} />},
        {key: 'id', label: '能力 ID', children: <Typography.Text code>{capability.capability_id}</Typography.Text>},
        {key: 'summary', label: '摘要', children: capability.summary ?? '—', span: 2},
      ]} />
      <Typography.Title level={4} style={{marginTop: 24}}>版本历史</Typography.Title>
      <Table
        rowKey="version"
        size="small"
        pagination={false}
        dataSource={capability.versions ?? []}
        locale={{emptyText: '尚未上传版本'}}
        columns={[
          {title: '版本', dataIndex: 'version', key: 'version'},
          {title: '状态', dataIndex: 'status', key: 'status', render: (value: string) => <StatusTag status={value} />},
          {
            title: 'sha256',
            dataIndex: 'archive_sha256',
            key: 'sha256',
            render: (value: string) => <Typography.Text code>{value?.slice(0, 16)}…</Typography.Text>,
          },
          {
            title: '发布时间',
            dataIndex: 'published_at',
            key: 'published_at',
            render: (value?: string | null) => value ?? '—',
          },
          {
            title: '操作',
            key: 'actions',
            render: (_, version) => <VersionActions capability={capability} version={version} onChanged={onChanged} />,
          },
        ]}
      />
    </DetailDrawer>
  );
}
```

- [x] **Step 5: 给上传向导增加可选类型标题**

`VersionUploadWizard` props 增加 `kindLabel?: string`，函数参数默认 `kindLabel = '能力'`；标题改为：

```tsx
title={`上传${kindLabel}新版本（上传→解析→扫描→草稿→发布）`}
```

其余步骤、错误分类、扫描摘要和发布确认不变。

- [x] **Step 6: 运行测试与类型检查**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/capability/__tests__/CapabilityFlows.test.tsx && pnpm typecheck`
Expected: PASS。

- [x] **Step 7: 请求提交授权**

验证通过后，询问用户是否提交本任务；未授权不提交。

---

### Task 4: 实现固定 kind 的通用面板与三个资源视图

**Files:**
- Create: `uwork-console/src/domains/platform/capability/CapabilityPanel.tsx`
- Create: `uwork-console/src/domains/platform/capability/PluginPanel.tsx`
- Create: `uwork-console/src/domains/platform/capability/SkillPanel.tsx`
- Create: `uwork-console/src/domains/platform/capability/ConnectorPanel.tsx`
- Test: `uwork-console/src/domains/platform/capability/__tests__/CapabilityPanel.test.tsx`

**Interfaces:**
- Consumes: Task 1–3 的全部类型与组件。
- Produces: `CapabilityPanel({kind})`、`PluginPanel()`、`SkillPanel()`、`ConnectorPanel()`。

- [x] **Step 1: 写面板失败测试**

```tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter, useLocation} from 'react-router';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import {CapabilityPanel} from '../CapabilityPanel';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function renderPanel(kind: 'plugin' | 'skill' | 'connector', entry = '/ops/capability-market') {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <CapabilityPanel kind={kind} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CapabilityPanel', () => {
  it('技能 Tab 固定请求 kind=skill 且不渲染类型筛选', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {items: [], page: 0, size: 20, total: 0}));
    vi.stubGlobal('fetch', fetchMock);
    renderPanel('skill');

    expect(await screen.findByRole('button', {name: /新建技能/})).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities?kind=skill',
      expect.objectContaining({method: 'GET'}),
    );
    expect(screen.queryByText('类型')).toBeNull();
  });

  it('状态筛选写入 URL 并重新请求', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {items: [], page: 0, size: 20, total: 0}));
    vi.stubGlobal('fetch', fetchMock);
    renderPanel('connector');

    await screen.findByRole('button', {name: /新建连接器/});
    await userEvent.click(screen.getByText('已发布'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities?kind=connector&status=published',
      expect.objectContaining({method: 'GET'}),
    ));
    expect(screen.getByTestId('location')).toHaveTextContent('status=published');
  });

  it('查询失败与空数据分开呈现', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(500, {
      status: 500,
      code: 'INTERNAL_ERROR',
      detail: '内部错误原文不得展示',
    })));
    renderPanel('plugin');

    expect(await screen.findByText(/插件列表加载失败/)).toBeInTheDocument();
    expect(screen.queryByText('暂无插件')).toBeNull();
  });
});
```

- [x] **Step 2: 运行测试确认失败**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/capability/__tests__/CapabilityPanel.test.tsx`
Expected: FAIL，模块不存在。

- [x] **Step 3: 实现通用面板**

```tsx
import {useQuery} from '@tanstack/react-query';
import {Alert, Button, Empty, Flex, Pagination, Segmented, Skeleton, theme} from 'antd';
import {useState, type CSSProperties} from 'react';
import {useSearchParams} from 'react-router';
import {
  listCapabilities,
  type Capability,
  type CapabilityKind,
  type CapabilityStatus,
} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import {CapabilityCard, CapabilityNewCard} from './CapabilityCards';
import CapabilityCreateModal from './CapabilityCreateModal';
import CapabilityDetailDrawer from './CapabilityDetailDrawer';
import {capabilityMeta} from './capabilityMeta';
import VersionUploadWizard from '../catalog/VersionUploadWizard';

const STATUS_OPTIONS = [
  {label: '全部', value: 'all'},
  {label: '草稿', value: 'draft'},
  {label: '已发布', value: 'published'},
  {label: '已退役', value: 'retired'},
];
const PAGE_SIZE = 20;

function failureText(cause: unknown, fallback: string) {
  const failure = formatApiError(cause, fallback);
  const metadata = [failure.code, failure.traceId ? `trace_id: ${failure.traceId}` : undefined]
    .filter(Boolean);
  return `${failure.detail}${metadata.length ? `（${metadata.join('，')}）` : ''}`;
}

export default function CapabilityPanel({kind}: {kind: CapabilityKind}) {
  const {token} = theme.useToken();
  const [searchParams, setSearchParams] = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [uploadFor, setUploadFor] = useState<string | null>(null);
  const meta = capabilityMeta(kind);
  const rawStatus = searchParams.get('status');
  const status: CapabilityStatus | undefined =
    rawStatus === 'draft' || rawStatus === 'published' || rawStatus === 'retired'
      ? rawStatus
      : undefined;
  const rawPage = Number(searchParams.get('page') ?? '0');
  const page = Number.isFinite(rawPage) ? Math.max(0, Math.trunc(rawPage)) : 0;
  const list = useQuery({
    queryKey: ['capabilities', kind, status ?? '', page],
    queryFn: () => listCapabilities(kind, status, page, PAGE_SIZE),
  });
  const selected = list.data?.items.find(item => item.capability_id === selectedId) ?? null;
  const gridStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(300px, 100%), 1fr))',
    gap: token.marginMD,
  };
  const updateParams = (key: string, value?: string) => {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (!value || value === 'all') next.delete(key);
      else next.set(key, value);
      if (key === 'status') next.delete('page');
      return next;
    }, {replace: true});
  };
  const clearFilters = () => updateParams('status');
  const refresh = () => list.refetch();

  return (
    <>
      <Flex wrap gap={token.marginSM} style={{marginBottom: token.marginMD}}>
        <Segmented
          value={status ?? 'all'}
          onChange={value => updateParams('status', String(value))}
          options={STATUS_OPTIONS}
        />
      </Flex>
      {list.isError ? (
        <Alert
          type="error"
          showIcon
          title={failureText(list.error, `${meta.label}列表加载失败，请稍后重试`)}
          action={<Button onClick={refresh}>重试</Button>}
        />
      ) : list.isLoading ? (
        <div style={gridStyle}>
          {Array.from({length: 4}, (_, index) => (
            <Skeleton.Node key={index} active style={{width: '100%', height: 220}} />
          ))}
        </div>
      ) : (
        <>
          <div style={gridStyle}>
            <CapabilityNewCard kind={kind} onClick={() => setCreateOpen(true)} />
            {(list.data?.items ?? []).map(capability => (
              <CapabilityCard
                key={capability.capability_id}
                capability={capability}
                onOpen={item => setSelectedId(item.capability_id)}
                onUpload={item => setUploadFor(item.capability_id)}
              />
            ))}
            {(list.data?.items ?? []).length === 0 && status && (
              <Empty
                description={`无匹配的${meta.label}`}
                style={{gridColumn: '1 / -1'}}>
                <Button onClick={clearFilters}>清除筛选</Button>
              </Empty>
            )}
          </div>
          {(list.data?.total ?? 0) > PAGE_SIZE && (
            <Pagination
              align="end"
              current={page + 1}
              pageSize={PAGE_SIZE}
              total={list.data?.total ?? 0}
              showSizeChanger={false}
              onChange={nextPage => updateParams('page', nextPage === 1 ? undefined : String(nextPage - 1))}
              style={{marginTop: token.marginMD}}
            />
          )}
        </>
      )}
      <CapabilityCreateModal
        kind={kind}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          void refresh();
        }}
      />
      <CapabilityDetailDrawer
        capability={selected}
        open={selected !== null}
        onClose={() => setSelectedId(null)}
        onChanged={refresh}
        onUpload={capability => setUploadFor(capability.capability_id)}
      />
      <VersionUploadWizard
        open={uploadFor !== null}
        capabilityId={uploadFor}
        kindLabel={meta.label}
        onCancel={() => setUploadFor(null)}
        onDone={() => {
          setUploadFor(null);
          refresh();
        }}
      />
    </>
  );
}
```

- [x] **Step 4: 新增三个薄视图**

```tsx
// PluginPanel.tsx
import CapabilityPanel from './CapabilityPanel';
export default function PluginPanel() {
  return <CapabilityPanel kind="plugin" />;
}
```

```tsx
// SkillPanel.tsx
import CapabilityPanel from './CapabilityPanel';
export default function SkillPanel() {
  return <CapabilityPanel kind="skill" />;
}
```

```tsx
// ConnectorPanel.tsx
import CapabilityPanel from './CapabilityPanel';
export default function ConnectorPanel() {
  return <CapabilityPanel kind="connector" />;
}
```

- [x] **Step 5: 运行测试与类型检查**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/capability/__tests__/CapabilityPanel.test.tsx && pnpm typecheck`
Expected: PASS。

- [x] **Step 6: 请求提交授权**

验证通过后，询问用户是否提交本任务；未授权不提交。

---

### Task 5: 接入能力市场单入口三 Tab、路由与菜单

**Files:**
- Create: `uwork-console/src/domains/platform/capability/CapabilityMarketPage.tsx`
- Modify: `uwork-console/src/App.tsx:21-72`
- Modify: `uwork-console/src/layout/AdminLayout.tsx:92-105`
- Test: `uwork-console/src/domains/platform/capability/__tests__/CapabilityMarketPage.test.tsx`
- Modify: `uwork-console/src/__tests__/routing.test.tsx:191-208`

**Interfaces:**
- Consumes: Task 4 的三个面板与 Task 1 的 Tab 元数据。
- Produces: 默认导出 `CapabilityMarketPage`；路由 `/ops/capability-market`。

- [x] **Step 1: 写页面壳失败测试**

```tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter, useLocation} from 'react-router';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import CapabilityMarketPage from '../CapabilityMarketPage';

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}

function renderMarket(entry: string) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <CapabilityMarketPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CapabilityMarketPage', () => {
  it('URL tab=skills 决定默认 Tab 与固定 kind 请求', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({items: [], page: 0, size: 20, total: 0}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    ));
    vi.stubGlobal('fetch', fetchMock);
    renderMarket('/ops/capability-market?tab=skills');

    expect(await screen.findByRole('button', {name: /新建技能/})).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities?kind=skill',
      expect.objectContaining({method: 'GET'}),
    );
  });

  it('切换 Tab 更新 URL 并重置旧筛选', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({items: [], page: 0, size: 20, total: 0}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    )));
    renderMarket('/ops/capability-market?tab=plugins&status=draft&page=2');

    await screen.findByRole('button', {name: /新建插件/});
    await userEvent.click(screen.getByRole('tab', {name: '连接器'}));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('tab=connectors'));
    expect(screen.getByTestId('location')).not.toHaveTextContent('status=draft');
    expect(screen.getByTestId('location')).not.toHaveTextContent('page=2');
  });

  it('非法 tab 回落到插件', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({items: [], page: 0, size: 20, total: 0}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    )));
    renderMarket('/ops/capability-market?tab=unknown');

    expect(await screen.findByRole('button', {name: /新建插件/})).toBeInTheDocument();
  });
});
```

- [x] **Step 2: 运行测试确认失败**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/capability/__tests__/CapabilityMarketPage.test.tsx`
Expected: FAIL，模块不存在。

- [x] **Step 3: 实现页面壳**

```tsx
import {Tabs} from 'antd';
import {useSearchParams} from 'react-router';
import PageHeader from '@/components/PageHeader';
import ConnectorPanel from './ConnectorPanel';
import PluginPanel from './PluginPanel';
import SkillPanel from './SkillPanel';
import {CAPABILITY_TABS, isCapabilityTab} from './capabilityMeta';

export default function CapabilityMarketPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('tab');
  const activeKey = isCapabilityTab(requested) ? requested : 'plugins';
  const panels = {
    plugins: <PluginPanel />,
    skills: <SkillPanel />,
    connectors: <ConnectorPanel />,
  };

  return (
    <>
      <PageHeader
        title="平台能力市场"
        description="插件、技能与连接器的公共供给管理；上传 zip，解析扫描后发布。"
      />
      <Tabs
        activeKey={activeKey}
        onChange={key => setSearchParams({tab: key}, {replace: true})}
        items={CAPABILITY_TABS.map(item => ({
          key: item.tab,
          label: item.label,
          children: item.tab === activeKey ? panels[item.tab] : null,
        }))}
      />
    </>
  );
}
```

- [x] **Step 4: 接入路由与菜单**

`App.tsx` 增加：

```tsx
const CapabilityMarketPage = lazy(() => import('./domains/platform/capability/CapabilityMarketPage'));
```

删除 `/ops/catalog` 路由，新增：

```tsx
<Route path="/ops/capability-market" element={<CapabilityMarketPage />} />
```

`AdminLayout.tsx` 的供给组改为：

```tsx
{label: '能力市场', path: '/ops/capability-market', icon: <AppstoreOutlined />},
{label: '专家定义', path: '/ops/experts', icon: <BookOutlined />},
```

- [x] **Step 5: 更新路由测试**

将 `routing.test.tsx` 的菜单期望改为：

```ts
expect(keys.slice(0, 4)).toEqual([
  '/ops/overview',
  'group-供给',
  '/ops/capability-market',
  '/ops/experts',
]);
```

旧路由测试改为：

```ts
it('旧 /ops/catalog 不留兼容：落未匹配路径并按令牌回落', async () => {
  storeToken('tok-ops', 'ops');
  stubFetch();
  renderApp('/ops/catalog');
  expect(await screen.findByTestId('current-path')).toHaveTextContent('/ops/overview');
  expect(screen.queryByText('制品目录')).toBeNull();
});
```

- [x] **Step 6: 运行测试与类型检查**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/capability/__tests__/CapabilityMarketPage.test.tsx src/__tests__/routing.test.tsx && pnpm typecheck`
Expected: PASS。

- [x] **Step 7: 请求提交授权**

验证通过后，询问用户是否提交本任务；未授权不提交。

---

### Task 6: 修正运营概览的能力文案与 Tab 深链

**Files:**
- Modify: `uwork-console/src/domains/platform/overview/OverviewPage.tsx:1-162`
- Modify: `uwork-console/src/domains/platform/overview/__tests__/OverviewPage.test.tsx:1-228`

**Interfaces:**
- Consumes: `capabilityTab(kind)`。
- Produces: `capabilityMarketPath(kind): string`，返回 `/ops/capability-market?tab=${capabilityTab(kind)}`。

- [x] **Step 1: 先把现有概览测试改为新口径**

- 将 `已发布制品` 全部改为 `已发布能力`。
- 将 `草稿制品` 全部改为 `草稿能力`。
- 将 `上传制品版本` 改为 `上传能力版本`。
- 草稿待办断言改为包含具体类型，例如 `技能「草稿技能」待上传/发布`。
- 新增断言：任何能力待办路径都包含 `/ops/capability-market?tab=`，不再包含 `/ops/catalog`。

- [x] **Step 2: 运行测试确认失败**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/overview/__tests__/OverviewPage.test.tsx`
Expected: FAIL，页面仍输出旧文案与旧路由。

- [x] **Step 3: 实现概览修正**

在 `OverviewPage.tsx` 引入：

```ts
import {capabilityTab} from '../capability/capabilityMeta';

function capabilityMarketPath(kind: 'plugin' | 'skill' | 'connector') {
  return `/ops/capability-market?tab=${capabilityTab(kind)}`;
}
```

指标卡改为：

```tsx
<MetricCard
  key="published-capabilities"
  label="已发布能力"
  value={capabilities.isLoading ? '—' : publishedCapabilities}
  loading={capabilities.isLoading}
  onClick={() => navigate('/ops/capability-market')}
  hint="插件 / 技能 / 连接器"
/>
```

草稿指标同步改为“草稿能力”。待办映射改为：

```tsx
.map(item => ({
  kind: 'draft' as const,
  text: `${{plugin: '插件', skill: '技能', connector: '连接器'}[item.kind]}「${item.display_name}」待上传/发布`,
  path: capabilityMarketPath(item.kind),
}))
```

快捷入口改为：

```tsx
{label: '上传能力版本', path: '/ops/capability-market?tab=plugins'},
```

- [x] **Step 4: 运行测试与类型检查**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/overview/__tests__/OverviewPage.test.tsx && pnpm typecheck`
Expected: PASS。

- [x] **Step 5: 请求提交授权**

验证通过后，询问用户是否提交本任务；未授权不提交。

---

### Task 7: 删除旧通用页、保留版本测试并做全量验证

**Files:**
- Delete: `uwork-console/src/domains/platform/catalog/CapabilitiesPage.tsx`
- Delete: `uwork-console/src/domains/platform/catalog/__tests__/CapabilitiesPage.test.tsx`
- Create: `uwork-console/src/domains/platform/capability/__tests__/CapabilityVersionFlows.test.tsx`
- Modify: `uwork-console/src/api/catalog.ts:1`（注释最终校对）

**Interfaces:**
- Consumes: Task 1–6 的已完成实现。
- Produces: 旧 `/ops/catalog` 与 `CapabilitiesPage` 零引用；版本操作测试不丢失。

- [x] **Step 1: 迁移既有版本操作测试**

把 `CapabilitiesPage.test.tsx` 中 `VersionActions 发布二次确认`、`CapabilityActions 下架与回滚`、`VersionUploadWizard 三分类报错文案` 三个 describe 原样迁入 `CapabilityVersionFlows.test.tsx`，保留导入、夹具和断言；不迁移旧 `CapabilitiesPage` 列表与新建通用能力用例。

- [x] **Step 2: 运行迁移后的版本测试**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/capability/__tests__/CapabilityVersionFlows.test.tsx`
Expected: PASS。

- [x] **Step 3: 删除旧页面与旧测试**

删除 `CapabilitiesPage.tsx` 与 `CapabilitiesPage.test.tsx`。不得删除 `VersionActions.tsx`、`VersionUploadWizard.tsx` 或 `api/catalog.ts`。

- [x] **Step 4: 扫描旧入口与旧命名**

使用 Grep 工具搜索 `uwork-console/src`，pattern 为 `制品目录|已发布制品|草稿制品|/ops/catalog|CapabilitiesPage`。

Expected: 零命中；如命中，按来源修正，不保留兼容别名。

- [x] **Step 5: 运行控制台三门**

```bash
cd uwork-console
pnpm typecheck
pnpm test
pnpm build
```

Expected: 全部 PASS；构建产物不得提交。

- [x] **Step 6: 运行仓库护栏并归因**

```bash
make guardrails
```

Expected：禁用词、依赖方向、内核预算、客户端零双轨门通过；文档链接门可能仍因既有 `docs/reports/` 附件缺失失败。记录失败路径并确认本次修改文档的相对链接全部可解析；不修改无关报告或附件。

- [x] **Step 7: 浏览器走查**

1. 启动 `uwork-server` 本地服务与 `cd uwork-console && pnpm dev`。
2. 使用既有运营账号登录 `http://127.0.0.1:5180/ops/login`，不在计划或会话中记录凭证。
3. 打开 `/ops/capability-market`，检查菜单与面包屑均为“能力市场”。
4. 依次切换插件、技能、连接器，确认 URL `tab` 更新、卡片网格与新建卡正确、无类型下拉。
5. 打开任一能力详情 Drawer，确认摘要、版本表和上传入口可见；不执行发布、下架或回滚等写操作。
6. 切换浅色/深色与 375px 窄屏，确认卡片不溢出、按钮可达、文字与状态可辨。
7. 关闭浏览器页与自己启动的 dev server；保留用户已有页面。

- [x] **Step 8: 最终 diff 复核**

```bash
git status --short
git diff --check
git diff -- uwork-console/src docs/design docs/plans/capability-market-console-correction-2026-11-30.md
```

确认无后端、数据库、企业端或无关文件改动；确认未提交构建产物。

- [x] **Step 9: 请求提交授权**

向用户汇总真实验证结果与既有护栏红项，询问是否提交；未授权不提交。

---

## 风险与回滚

| 风险 | 预防 | 回滚 |
|---|---|---|
| 三个 Tab 同时发起请求导致重复读取 | 按当前 Tab 条件渲染面板，并用请求测试确认只出现固定 kind 查询 | 回滚 Task 5 路由与菜单 |
| 创建后列表不刷新 | 创建成功调用 `refresh()`，查询 key 含 kind/status/page | 回滚 Task 4 面板 |
| 详情 Drawer 展示过期版本 | 列表统一 `refetch`，Drawer 从最新列表按 ID 派生 | 回滚 Task 3 Drawer |
| 分页与筛选 URL 不一致 | 状态变化清空 page；页码从 URL 解析并限制非负 | 回滚 Task 1 分页参数 |
| 旧页面删除后测试丢失 | 先迁移版本操作测试并跑绿，再删旧文件 | 从本任务提交恢复旧测试文件 |
| 完整护栏被既有附件断链干扰 | 变更文档单独校验，记录既有失败路径 | 不处理无关报告 |

本计划不涉及数据迁移；回滚只需恢复 `uwork-console` 对应提交。已回写设计文档如暂缓实施，保持目标口径不变，不把代码回滚描述成设计翻案。

## 完成判据

- `/ops/capability-market` 是唯一能力市场入口，三 Tab 顺序固定且 URL 可复现。
- 三个 Tab 分别请求 `kind=plugin|skill|connector`，不再出现通用类型筛选或混合表。
- 卡片、首位新建卡、详情 Drawer、状态筛选、分页和错误/空态完整可用。
- 现有 zip 上传、扫描、发布、退役、下架、回滚接口与二次确认不变。
- 概览与当前设计文档统一使用“能力”；“制品”只描述 zip 文件。
- `pnpm typecheck`、`pnpm test`、`pnpm build` 通过；浏览器只读走查通过；护栏新增问题为零。
