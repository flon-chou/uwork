import {
  AppstoreOutlined,
  DownOutlined,
  EditOutlined,
  MessageOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { Button, Dropdown, Switch, type MenuProps } from "antd";
import type { ReactNode } from "react";
import { NavLink, useNavigate } from "react-router";
import { AUTOMATION_COPY, AUTOMATION_GUIDE_TEXT } from "../../copy/automation";
import {
  useAutomationKeepAwake,
  useSetAutomationKeepAwake,
} from "../../queries/automation";

/** 定时任务页外壳：页头（刷新＋新建下拉）＋保持本机唤醒＋三页签（定时任务／模板／执行记录）。 */
export function AutomationShell({
  onRefresh,
  children,
}: {
  onRefresh: () => void;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const keepAwake = useAutomationKeepAwake();
  const setKeepAwake = useSetAutomationKeepAwake();
  const createItems: MenuProps["items"] = [
    { key: "blank", label: AUTOMATION_COPY.createBlank, icon: <EditOutlined /> },
    { key: "template", label: AUTOMATION_COPY.createFromTemplate, icon: <AppstoreOutlined /> },
    { key: "chat", label: AUTOMATION_COPY.createInChat, icon: <MessageOutlined /> },
  ];
  const onCreateMenu: MenuProps["onClick"] = ({ key }) => {
    if (key === "blank") navigate("/automations", { state: { openCreate: true } });
    else if (key === "template") navigate("/automations/templates");
    else navigate("/chat", { state: { newDraft: true, draftText: AUTOMATION_GUIDE_TEXT } });
  };
  const tabClass = ({ isActive }: { isActive: boolean }) =>
    `uw-automation-tab${isActive ? " is-active" : ""}`;
  return (
    <div className="uw-page">
      <div className="uw-page-inner">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">{AUTOMATION_COPY.title}</h1>
          </div>
          <div className="uw-automation-actions">
            <Button
              size="large"
              icon={<ReloadOutlined />}
              aria-label={AUTOMATION_COPY.refresh}
              title={AUTOMATION_COPY.refresh}
              onClick={onRefresh}
            />
            <Dropdown trigger={["click"]} menu={{ items: createItems, onClick: onCreateMenu }}>
              <Button type="primary" size="large">
                {AUTOMATION_COPY.newTask} <DownOutlined />
              </Button>
            </Dropdown>
          </div>
        </div>
        <div className="uw-automation-keepawake">
          <span className="uw-automation-keepawake-label">{AUTOMATION_COPY.keepAwake}</span>
          <span className="uw-automation-field-note">{AUTOMATION_COPY.keepAwakeHint}</span>
          <Switch
            checked={keepAwake.data === true}
            loading={keepAwake.isPending}
            aria-label={AUTOMATION_COPY.keepAwake}
            onChange={(value) => setKeepAwake.mutate(value)}
          />
        </div>
        <nav className="uw-automation-tabs" aria-label={AUTOMATION_COPY.title}>
          <NavLink to="/automations" end className={tabClass}>{AUTOMATION_COPY.tabTasks}</NavLink>
          <NavLink to="/automations/templates" className={tabClass}>{AUTOMATION_COPY.tabTemplates}</NavLink>
          <NavLink to="/automations/runs" className={tabClass}>{AUTOMATION_COPY.tabRuns}</NavLink>
        </nav>
        {children}
      </div>
    </div>
  );
}
