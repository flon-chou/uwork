import { Alert, App, Button, Card, Input, Modal, Progress, Skeleton, Space, Tag, Typography } from "antd";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useOrgMe } from "../queries/identity";
import { useModelCatalog } from "../queries/settings";
import { orgRoleLabel, orgStatusLabel } from "../copy/labels";
import { DangerButton } from "../components/ui/DangerButton";
import { ModelIcon } from "../components/models/ModelIcon";
import { isChatModel } from "../components/ModelPicker";

interface MeOrg { organization: { id: string; name: string; status: string } | null; role: "owner" | "admin" | "member" | null; allowed_model_ids?: string[]; quota?: { period: string; quota_credits: string; used_credits: string; remaining_credits: string } }
interface SpaceRow { id: string; name: string; status: "active" | "archived" | "deleted"; version: number }

export default function Organization() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const me = useOrgMe();
  const catalog = useModelCatalog();
  const [creating, setCreating] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [spaces, setSpaces] = useState<SpaceRow[]>([]);
  const [seats, setSeats] = useState<{ total: number; active_used: number; pending_invitations: number } | null>(null);
  const loadDetails = async (orgId: string) => {
    const [detail, list] = await Promise.all([window.uwork.org.detail(orgId), window.uwork.org.spaces(orgId)]);
    if (detail.status === 200) setSeats(detail.body.seats as typeof seats);
    if (list.status === 200) setSpaces((list.body.spaces as SpaceRow[]) ?? []);
  };
  const load = async () => {
    const result = await window.uwork.org.me();
    await me.refetch();
    if (result.status === 200 && result.body.organization) await loadDetails(String((result.body.organization as { id: string }).id));
  };
  useEffect(() => {
    if (me.data?.status === 200 && me.data.body.organization) void loadDetails(String((me.data.body.organization as { id: string }).id));
  }, [me.data]);
  if (me.isPending) return <div className="uw-page"><div className="uw-page-inner-narrow"><Skeleton active /></div></div>;
  if (me.isError || (me.data !== undefined && me.data.status !== 200)) return <div className="uw-page"><div className="uw-page-inner-narrow"><Card><Alert type="error" title="组织信息读取失败" description="网络或服务暂不可用，不会误判为无组织。" action={<Button onClick={() => void load()}>重试</Button>} /></Card></div></div>;
  const body = me.data.body as unknown as MeOrg;
  if (body.organization == null) return (
    <div className="uw-page"><div className="uw-page-inner-narrow">
      <Card>
        <Typography.Title level={4}>我的组织</Typography.Title>
        <Alert type="info" title="当前账号未加入组织" description="请通过邮件邀请链接加入，或在控制台开通组织；开通后可共享席位与额度。" />
        {/* 空态下一步（C12）：页内开通步骤与刷新 */}
        <Space orientation="vertical" className="uw-stack">
          <Button onClick={() => setStepsOpen(true)}>查看开通步骤</Button>
          <Button onClick={() => void load()}>刷新状态</Button>
        </Space>
        <Modal open={stepsOpen} title="组织开通步骤" footer={null} onCancel={() => setStepsOpen(false)}>
          <ol className="uw-org-steps">
            <li>管理员在控制台开通组织并配置固定席位套餐；</li>
            <li>管理员邀请你的账号邮箱加入组织；</li>
            <li>你通过邮件邀请链接完成加入；</li>
            <li>加入后本页显示席位、个人额度与授权模型。</li>
          </ol>
        </Modal>
      </Card>
    </div></div>
  );
  const orgId = body.organization.id;
  const allowed = body.allowed_model_ids ?? [];
  const models = (catalog.data?.models ?? []).filter(
    (model) => model.is_available
      && isChatModel(model)
      && (allowed.length === 0 || allowed.includes(model.model_id)),
  );
  const leave = async () => {
    const result = await window.uwork.org.leave(orgId);
    if (result.status === 200) { message.success("已退出组织，个人数据不受影响"); navigate("/"); }
    else message.error(result.body.code === "ORG_OWNER_TRANSFER_REQUIRED" ? "请先移交组织再退出" : "退出失败，请稍后重试");
  };
  const createSpace = async () => {
    const result = await window.uwork.org.createSpace(orgId, newName.trim());
    if (result.status === 200) { message.success("空间已创建"); setCreating(false); setNewName(""); await loadDetails(orgId); }
    else message.error("创建失败，请稍后重试");
  };
  return (
    <div className="uw-page"><div className="uw-page-inner">
      <div className="uw-page-head"><div><h1 className="uw-page-title">我的组织</h1><p className="uw-page-sub">额度、授权模型与组织空间</p></div></div>
      <Space orientation="vertical" size="middle" className="uw-stack">
        <Card title={body.organization.name} extra={<Tag>{orgRoleLabel(body.role ?? undefined)}</Tag>}>
          <Space size="large" wrap><span>席位：{seats ? `${seats.active_used}/${seats.total}` : "—"}（待接受 {seats?.pending_invitations ?? "—"}）</span><span>状态：{orgStatusLabel(body.organization.status)}</span><DangerButton confirmTitle="确认退出组织" confirmDescription="退出后将失去组织空间与额度访问，个人数据不受影响。" onConfirm={leave}>退出组织</DangerButton></Space>
        </Card>
        <Card title={`个人额度（${body.quota?.period ?? "当期"}）`} size="small">{body.quota ? <><Progress percent={Number(body.quota.quota_credits) ? Math.round(Number(body.quota.used_credits) / Number(body.quota.quota_credits) * 100) : 0} /><Typography.Text type="secondary">已用 {body.quota.used_credits} / 额度 {body.quota.quota_credits}（余量 {body.quota.remaining_credits}）</Typography.Text></> : <Alert type="info" title="管理员尚未为你配置当期月度额度" />}</Card>
        <Card title="授权模型（组织策略）" size="small"><Space wrap>{models.map((model) => (
          <Tag key={model.model_id}>
            <ModelIcon iconUrl={model.icon_url} size={16} />
            {model.label || model.model_id}
          </Tag>
        ))}</Space><Typography.Paragraph type="secondary">仅展示模型目录与组织授权清单的交集；未授权模型不可发起会话。</Typography.Paragraph></Card>
        <Card title="组织空间" size="small" extra={(body.role === "owner" || body.role === "admin") && <Button size="small" onClick={() => setCreating(true)}>创建空间</Button>}>
          <Space orientation="vertical" className="uw-stack">{spaces.map((space) => <Space key={space.id}><span>{space.name}</span><Tag>{orgStatusLabel(space.status)}</Tag></Space>)}</Space>
        </Card>
      </Space>
      <Modal open={creating} title="创建组织空间" onCancel={() => setCreating(false)} onOk={() => void createSpace()}><Input aria-label="空间名称" value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="空间名称" /></Modal>
    </div></div>
  );
}
