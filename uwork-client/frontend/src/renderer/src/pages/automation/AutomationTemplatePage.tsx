import { useNavigate } from "react-router";
import { QueryState } from "../../components/QueryState";
import { CardGrid } from "../../components/ui/CardGrid";
import { AUTOMATION_COPY } from "../../copy/automation";
import { useAutomationTemplates } from "../../queries/automation";
import { AutomationShell } from "./AutomationShell";
import { templateIcon } from "./icons";
import "./automation.css";

export default function AutomationTemplatePage() {
  const navigate = useNavigate();
  const templates = useAutomationTemplates();
  return (
    <AutomationShell onRefresh={() => void templates.refetch()}>
      <QueryState
        query={templates}
        empty={(data) => data.length === 0}
        emptyTitle={AUTOMATION_COPY.templateEmpty}
      >
        {(data) => (
          <CardGrid minItemWidth={240}>
            {data.map((template) => (
              <button
                key={template.id}
                type="button"
                className="uw-automation-template-card"
                onClick={() => navigate("/automations", {
                  state: { automationTemplate: template },
                })}
              >
                <span className="uw-automation-template-icon" aria-hidden="true">
                  {templateIcon(template.icon)}
                </span>
                <span className="uw-automation-template-title">{template.title}</span>
                <span className="uw-automation-template-desc">{template.description}</span>
              </button>
            ))}
          </CardGrid>
        )}
      </QueryState>
    </AutomationShell>
  );
}
