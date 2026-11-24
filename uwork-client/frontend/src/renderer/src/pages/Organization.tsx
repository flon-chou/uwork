// 组织页（阶段 4 T13；US-ENT-01 客户端半边＋US-ENT-06 退出＋US-ENT-09 授权模型视图）：
// 组织信息/席位三数、个人额度余量（已用/额度）、授权模型视图（白名单外置灰＋「组织未授权」）、
// 空间目录（member 可见；admin 创建入口；archived/deleted 墓碑同步后本地缓存归档、拒绝新轮）、
// 自助退出（member；owner 阻止并提示先转让——P1 流程引导文案）。
// 渲染层零 electron 导入；数据经 preload 白名单 org.* IPC（主进程 HTTP）。

import {Alert, Button, Card, Input, List, Modal, Progress, Space, Tag, Typography, message} from "antd";
import {useEffect, useState} from "react";
import {useNavigate} from "react-router";


interface MeOrg {
  organization: {id: string; name: string; status: string} | null;
  role: "owner" | "admin" | "member" | null;
  allowed_model_ids?: string[];
  quota?: {period: string; quota_credits: string; used_credits: string; remaining_credits: string};
}

interface SpaceRow {
  id: string;
  name: string;
  status: "active" | "archived" | "deleted";
  version: number;
}

/** 全量公开模型（展示层样本；置灰判定以组织 allowed_model_ids 为准）。 */
const KNOWN_MODELS = ["model-a", "model-b", "model-c"];

export default function Organization() {
  const [me, setMe] = useState<MeOrg | null>(null);
  const [seats, setSeats] = useState<{total: number; active_used: number; pending_invitations: number} | null>(null);
  const [spaces, setSpaces] = useState<SpaceRow[]>([]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [loadError, setLoadError] = useState(false);
  const navigate = useNavigate();

  const loadMe = async () => {
    setLoadError(false);
    try {
      const result = await window.uwork.org.me();
      if (result.status !== 200) {
        setMe({organization: null, role: null});
        setLoadError(true);
        return;
      }
      if (!result.body.organization) {
        setMe({organization: null, role: null});
        return;
      }
      const meOrg = result.body as unknown as MeOrg;
      setMe(meOrg);
      const detail = await window.uwork.org.detail(String(meOrg.organization!.id));
      if (detail.status === 200) setSeats(detail.body.seats as typeof seats);
      const spaceList = await window.uwork.org.spaces(String(meOrg.organization!.id));
      if (spaceList.status === 200) setSpaces((spaceList.body.spaces as SpaceRow[]) ?? []);
    } catch {
      setMe({organization: null, role: null});
      setLoadError(true);
    }
  };

  useEffect(() => {
    void loadMe();
  }, []);

  if (me === null) {
    return null;
  }
  if (me.organization === null && loadError) {
    return (
      <div className="uw-page">
        <div className="uw-page-inner-narrow">
          <Card>
            <Typography.Title level={4}>组织</Typography.Title>
            <Alert type="error" showIcon title="组织信息读取失败"
              description="网络或服务暂不可用；已保留页面上下文，不会误判为无组织。" />
            <Button style={{marginTop: 12}} onClick={() => void loadMe()}>重试</Button>
          </Card>
        </div>
      </div>
    );
  }
  if (me.organization === null) {
    return (
      <div className="uw-page">
        <div className="uw-page-inner-narrow">
          <Card>
            <Typography.Title level={4}>组织</Typography.Title>
            <Alert type="info" message="当前账号未加入组织；可通过邮件邀请链接加入，或在控制台开通组织。" />
          </Card>
        </div>
      </div>
    );
  }
  const orgId = me.organization.id;
  const quota = me.quota;
  const allowed = me.allowed_model_ids ?? null;

  const leave = async () => {
    const result = await window.uwork.org.leave(orgId);
    if (result.status === 200) {
      message.success("已退出组织（个人数据不受影响）");
      navigate("/");
      return;
    }
    if (result.body.code === "ORG_OWNER_TRANSFER_REQUIRED") {
      message.error("owner 不能直接退出：请先经转让流程移交组织（解散为后续迭代项）");
      return;
    }
    message.error(`退出失败：${String(result.body.detail ?? result.status)}`);
  };

  const createSpace = async () => {
    const result = await window.uwork.org.createSpace(orgId, newName.trim());
    if (result.status === 200) {
      message.success("空间已创建");
      setCreating(false);
      setNewName("");
      const refreshed = await window.uwork.org.spaces(orgId);
      if (refreshed.status === 200) {
        setSpaces((refreshed.body.spaces as SpaceRow[]) ?? []);
      }
      return;
    }
    message.error(`创建失败：${String(result.body.detail ?? result.body.code)}`);
  };

  return (
    <div className="uw-page">
      <div className="uw-page-inner">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">我的组织</h1>
            <p className="uw-page-sub">额度、授权模型与组织空间</p>
          </div>
        </div>
        <Space direction="vertical" size="middle" style={{width: "100%"}}>
          <Card title={`组织 · ${me.organization.name}`} extra={<Tag>{me.role}</Tag>}>
            <Space size="large" wrap>
              <span>席位：{seats ? `${seats.active_used}/${seats.total}` : "-"}（待接受 {seats?.pending_invitations ?? "-"}）</span>
              <span>状态：{me.organization.status}</span>
              <Button danger={me.role !== "owner"} onClick={leave}>
                退出组织
              </Button>
            </Space>
          </Card>
          <Card title={`个人额度（${quota?.period ?? "当期"}）`} size="small">
            {quota ? (
              <>
                <Progress
                  percent={
                    Number(quota.quota_credits)
                      ? Math.round((Number(quota.used_credits) / Number(quota.quota_credits)) * 100)
                      : 0
                  }
                />
                <Typography.Text type="secondary">
                  已用 {quota.used_credits} / 额度 {quota.quota_credits}（余量 {quota.remaining_credits}；硬上限，无可放宽开关）
                </Typography.Text>
              </>
            ) : (
              <Alert type="info" message="管理员尚未为你配置当期月度额度" />
            )}
          </Card>
          <Card title="授权模型（组织策略）" size="small">
            <Space wrap>
              {KNOWN_MODELS.map(model => {
                // 整改 T13（F-18）：对齐 RoundService 收窄口径——allowed 非空才收窄；
                // `[]`＝不收窄（授权全部公开模型），不再整页置灰语义反转
                const authorized =
                  allowed === null || allowed.length === 0 || allowed.includes(model);
                return authorized ? (
                  <Tag key={model} color="blue">
                    {model}
                  </Tag>
                ) : (
                  <Tag key={model} title="组织未授权">
                    {model}（组织未授权）
                  </Tag>
                );
              })}
            </Space>
            <Typography.Paragraph type="secondary" style={{marginTop: 8, marginBottom: 0}}>
              灰置模型不可发起会话（三层拒绝：网关 403／预检拒／本页置灰）；白名单由组织管理员配置。
            </Typography.Paragraph>
          </Card>
          <Card
            title="组织空间"
            size="small"
            extra={
              me.role === "owner" || me.role === "admin" ? (
                <Button size="small" onClick={() => setCreating(true)}>
                  创建空间
                </Button>
              ) : null
            }
          >
            <List
              size="small"
              dataSource={spaces}
              renderItem={space => (
                <List.Item>
                  <Space>
                    <span>{space.name}</span>
                    {space.status !== "active" ? (
                      <Tag color="default">已归档（本地缓存归档，拒绝新轮）</Tag>
                    ) : (
                      <Tag color="green">可用</Tag>
                    )}
                    <Typography.Text type="secondary">v{space.version}</Typography.Text>
                  </Space>
                </List.Item>
              )}
            />
            <Typography.Paragraph type="secondary" style={{marginTop: 8, marginBottom: 0}}>
              空间为云端目录；本机执行会话与文件夹绑定随阶段 5 工作空间落地（Q-4 口径）。
            </Typography.Paragraph>
          </Card>
          <Modal
            open={creating}
            title="创建组织空间"
            onCancel={() => setCreating(false)}
            onOk={createSpace}
          >
            <Input
              placeholder="空间名称"
              aria-label="空间名称"
              value={newName}
              onChange={e => setNewName(e.target.value)}
            />
          </Modal>
        </Space>
      </div>
    </div>
  );
}
