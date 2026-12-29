// Hooks 设置页（G2，§3.20.8）：按事件分组展示已配置 hooks、处理器计数与绑定启停开关。
// 只读页：启停复用既有 capabilities.setEnabled(binding_id)（plugin:<id>:hooks.json）。

import { Switch } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAuthStore } from "../../authStore";
import {
  useCapabilitiesHooks,
  type HooksPluginRow,
} from "../../queries/capabilities";
import { accountKey } from "../../queries/keys";
import {
  SettingsCard,
  SettingsInlineError,
  SettingsNotice,
  SettingsQueryState,
  SettingsRow,
  SettingsSections,
  SettingsSection,
} from "../../components/settings/SettingsLayout";

export const HOOK_EVENT_ORDER = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
] as const;

interface HookEventGroup {
  plugin: HooksPluginRow;
  count: number;
}

function groupByEvent(rows: HooksPluginRow[]): Map<string, HookEventGroup[]> {
  const groups = new Map<string, HookEventGroup[]>();
  for (const plugin of rows) {
    for (const entry of plugin.events) {
      const list = groups.get(entry.event) ?? [];
      list.push({ plugin, count: entry.count });
      groups.set(entry.event, list);
    }
  }
  return groups;
}

export function HooksPage() {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const hooks = useCapabilitiesHooks();
  const [toggling, setToggling] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{
    row: HooksPluginRow;
    checked: boolean;
  } | null>(null);

  const toggle = async (row: HooksPluginRow, checked: boolean) => {
    setToggling(row.binding_id);
    setActionError(null);
    try {
      const result = await window.uwork.capabilities.setEnabled(row.binding_id, checked);
      if (result.status === 200) {
        await queryClient.invalidateQueries({
          queryKey: accountKey(accountId, "capabilities-hooks"),
        });
      } else {
        setActionError({ row, checked });
      }
    } catch {
      setActionError({ row, checked });
    } finally {
      setToggling(null);
    }
  };

  return (
    <SettingsSections data-testid="hooks-page">
      {actionError !== null && (
        <SettingsSection title="提示">
          <SettingsCard>
            <SettingsInlineError
              onRetry={() => void toggle(actionError.row, actionError.checked)}
            >
              Hooks 启停失败，请重试。
            </SettingsInlineError>
          </SettingsCard>
        </SettingsSection>
      )}
      <SettingsQueryState
        query={hooks}
        empty={(data) => data.hooks.every((row) => row.events.length === 0)
          && data.skipped.length === 0}
        emptyText="暂无已配置的 hooks"
      >
        {(data) => {
          const groups = groupByEvent(data.hooks);
          return (
            <>
              {data.skipped.length > 0 && (
                <SettingsSection title="已跳过项">
                  <SettingsCard>
                    <SettingsNotice tone="warning" title="部分 hooks 配置未生效">
                      <ul className="uw-hooks-skipped">
                        {data.skipped.map((item) => <li key={item}>{item}</li>)}
                      </ul>
                    </SettingsNotice>
                  </SettingsCard>
                </SettingsSection>
              )}
              {HOOK_EVENT_ORDER.filter((event) => (groups.get(event)?.length ?? 0) > 0)
                .map((event) => (
                  <SettingsSection key={event} title={event}>
                    <SettingsCard>
                      {(groups.get(event) ?? []).map(({ plugin, count }) => {
                        const title = plugin.display_name || plugin.plugin_name || plugin.plugin_id;
                        const pluginDisabled = !plugin.plugin_enabled;
                        return (
                          <SettingsRow
                            key={`${event}:${plugin.plugin_id}`}
                            title={title}
                            description={(
                              <>
                                <span>{count} 个处理器</span>
                                {pluginDisabled && <span> · 插件已停用，启用插件后生效</span>}
                              </>
                            )}
                            control={(
                              <Switch
                                size="small"
                                aria-label={`启用 ${title} 的 hooks`}
                                checked={plugin.binding_enabled}
                                disabled={pluginDisabled || toggling === plugin.binding_id}
                                loading={toggling === plugin.binding_id}
                                onChange={(checked) => void toggle(plugin, checked)}
                              />
                            )}
                          />
                        );
                      })}
                    </SettingsCard>
                  </SettingsSection>
                ))}
            </>
          );
        }}
      </SettingsQueryState>
    </SettingsSections>
  );
}

export default HooksPage;
