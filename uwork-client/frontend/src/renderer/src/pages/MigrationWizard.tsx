// 旧能力导入向导（T-b09；US-CLI-48；§1.8；L6）：
// 一次性向导（检测→预览→执行→报告）；源目录只读；可跳过（全新开始）。
// 数据经 preload migration.* IPC（内核 §3.18 scan/import 端点）。

import {Alert, Button, Card, Checkbox, List, Space, Steps, Typography, message} from "antd";
import {useState} from "react";
import {useNavigate} from "react-router";

interface ScanItem {
  id: string;
  kind: string;
  legacy_path: string;
  display_name: string;
  compatible: boolean;
  reason: string;
  market_hint: string;
}

interface ScanView {
  items: ScanItem[];
  reinstall: {legacy_path: string; reason: string; market_hint: string}[];
  skipped_residue: string[];
}

interface ImportView {
  imported: {capability_id: string; legacy_path: string;
             display_name: string; badge: string}[];
  reinstall: {legacy_path: string; market_hint: string}[];
  skipped: string[];
  failed: string[];
}

export default function MigrationWizard() {
  const [step, setStep] = useState(0);
  const [scan, setScan] = useState<ScanView | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [report, setReport] = useState<ImportView | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const detect = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await window.uwork.migration.scan();
      if (result.status === 200) {
        const view = result.body as unknown as ScanView;
        setScan(view);
        setSelected(new Set(view.items.filter((item) => item.compatible)
          .map((item) => item.id)));
        setStep(1);
      } else {
        message.error("旧目录扫描失败，请稍后重试");
      }
    } finally {
      setBusy(false);
    }
  };

  const runImport = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await window.uwork.migration.import([...selected]);
      if (result.status === 200) {
        setReport(result.body as unknown as ImportView);
        setStep(2);
      } else {
        message.error("导入失败——旧目录未受影响，可重试或跳过");
      }
    } finally {
      setBusy(false);
    }
  };

  const compatible = scan?.items.filter((item) => item.compatible) ?? [];

  return (
    <div className="uw-page">
      <div className="uw-page-inner-narrow">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">旧版数据迁移</h1>
            <p className="uw-page-sub">
              仅迁移旧版能力文件；账号凭证、会话历史、空间绑定与记忆不会被读取或迁移。
            </p>
          </div>
        </div>
        <Space direction="vertical" style={{width: "100%"}} size="large">
          <Steps
            current={step}
            items={[{title: "检测"}, {title: "预览"}, {title: "报告"}]}
          />
          {step === 0 && (
            <Card>
              <Space direction="vertical">
                <Typography.Text>
                  检测本机旧数据目录（~/.workdeck）。检测与导入全程只读旧目录。
                </Typography.Text>
                <Space>
                  <Button type="primary" loading={busy} onClick={() => void detect()}>
                    开始检测
                  </Button>
                  <Button onClick={() => navigate("/home")}>跳过，全新开始</Button>
                </Space>
              </Space>
            </Card>
          )}
          {step === 1 && scan && (
            <Card title="可迁移项">
              {compatible.length === 0 ? (
                <Alert type="info" showIcon message="未发现可迁移的兼容能力" />
              ) : (
                <List
                  dataSource={compatible}
                  renderItem={(item) => (
                    <List.Item
                      actions={[
                        <Checkbox
                          key="sel"
                          checked={selected.has(item.id)}
                          onChange={(event) => {
                            const next = new Set(selected);
                            if (event.target.checked) {
                              next.add(item.id);
                            } else {
                              next.delete(item.id);
                            }
                            setSelected(next);
                          }}
                        />,
                      ]}
                    >
                      <List.Item.Meta
                        title={`${item.display_name}（${item.kind === "skill" ? "技能" : "连接器"}）`}
                        description={item.legacy_path}
                      />
                    </List.Item>
                  )}
                />
              )}
              {scan.reinstall.length > 0 && (
                <Alert
                  style={{marginTop: 12}}
                  type="warning"
                  showIcon
                  message={`${scan.reinstall.length} 项不兼容，已列入重装清单`}
                  description={scan.reinstall.map((item) => item.legacy_path).join("、")}
                />
              )}
              <Space style={{marginTop: 16}}>
                <Button type="primary" loading={busy} disabled={selected.size === 0}
                  onClick={() => void runImport()}>
                  导入所选（{selected.size}）
                </Button>
                <Button onClick={() => navigate("/home")}>跳过，稍后再说</Button>
              </Space>
            </Card>
          )}
          {step === 2 && report && (
            <Card title="导入报告">
              <Typography.Paragraph>
                成功导入 {report.imported.length} 项（来源徽标「自旧版本导入」）；
                跳过 {report.skipped.length} 项；失败 {report.failed.length} 项
                （旧目录未受影响，可重试）。
              </Typography.Paragraph>
              {report.reinstall.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  style={{marginBottom: 12}}
                  message="重装清单（请到能力市场重装对应项）"
                  description={report.reinstall.map((item) => item.legacy_path).join("、")}
                />
              )}
              <Button type="primary" onClick={() => navigate("/capabilities")}>
                前往能力管理
              </Button>
            </Card>
          )}
        </Space>
      </div>
    </div>
  );
}
