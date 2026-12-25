import type { UseQueryResult } from "@tanstack/react-query";
import { Button } from "antd";
import type { HTMLAttributes, ReactNode } from "react";
import { isMacPlatform } from "../../../../shared/basic-settings";
import { queryErrorMessage } from "../../copy/errors";

/** 设置中心共享版式：分区、分组卡片、设置行与行内状态。 */

export function SettingsSections({ children, className = "", ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`uw-settings-sections${className ? ` ${className}` : ""}`} {...rest}>
      {children}
    </div>
  );
}

export function SettingsSection({ title, children, className = "" }: {
  title: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`uw-settings-section${className ? ` ${className}` : ""}`}>
      <h2 className="uw-settings-section-title">{title}</h2>
      {children}
    </section>
  );
}

export interface SettingsCardHeader {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}

export function SettingsCard({
  children,
  header,
  className = "",
  ...rest
}: HTMLAttributes<HTMLDivElement> & { header?: SettingsCardHeader }) {
  return (
    <div className={`uw-settings-card${className ? ` ${className}` : ""}`} {...rest}>
      {header !== undefined && (
        <div className="uw-settings-card-head">
          <div className="uw-settings-card-head-main">
            <h3 className="uw-settings-card-head-title">{header.title}</h3>
            {header.description !== undefined && (
              <p className="uw-settings-card-head-desc">{header.description}</p>
            )}
          </div>
          {header.action !== undefined && (
            <div className="uw-settings-card-head-action">{header.action}</div>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

export function SettingsRow({
  title,
  description,
  control,
  className = "",
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
}) {
  const hasDescription = description !== undefined
    && description !== null
    && description !== false
    && description !== "";
  return (
    <div
      className={`uw-settings-row${hasDescription ? "" : " uw-settings-row-compact"}${className ? ` ${className}` : ""}`}
      {...rest}
    >
      <div className="uw-settings-row-main">
        <div className="uw-settings-row-title">{title}</div>
        {hasDescription && <div className="uw-settings-row-desc">{description}</div>}
      </div>
      {control !== undefined && <div className="uw-settings-row-control">{control}</div>}
    </div>
  );
}

export function SettingsEmpty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="uw-settings-empty-state">
      <div className="uw-settings-empty-text">{children}</div>
      {action !== undefined && <div className="uw-settings-empty-action">{action}</div>}
    </div>
  );
}

export function SettingsInlineError({ children, onRetry, retryLabel = "重试" }: {
  children: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="uw-settings-inline-error" role="alert">
      <span>{children}</span>
      {onRetry !== undefined && (
        <Button size="small" onClick={onRetry}>{retryLabel}</Button>
      )}
    </div>
  );
}

export function SettingsNotice({ tone = "error", children, title }: {
  tone?: "error" | "warning" | "info" | "success";
  children: ReactNode;
  title?: ReactNode;
}) {
  return (
    <div className={`uw-settings-notice uw-settings-notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
      {title !== undefined && <div className="uw-settings-notice-title">{title}</div>}
      <div className="uw-settings-notice-body">{children}</div>
    </div>
  );
}

export function SettingsSkeletonRows({ rows = 3 }: { rows?: number }) {
  return (
    <div className="uw-settings-skeleton" role="status" aria-busy="true">
      <span className="uw-visually-hidden">加载中</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="uw-settings-skeleton-row" aria-hidden="true">
          <div className="uw-settings-skeleton-main">
            <span className="uw-settings-skeleton-line uw-settings-skeleton-line-title" />
            <span className="uw-settings-skeleton-line uw-settings-skeleton-line-desc" />
          </div>
          <span className="uw-settings-skeleton-line uw-settings-skeleton-line-control" />
        </div>
      ))}
    </div>
  );
}

export function SettingsQueryState<T>({
  query,
  empty,
  emptyText = "暂无内容",
  emptyAction,
  children,
  skeletonRows = 3,
}: {
  query: UseQueryResult<T, Error>;
  empty?: (data: T) => boolean;
  emptyText?: ReactNode;
  emptyAction?: ReactNode;
  children: (data: T) => ReactNode;
  skeletonRows?: number;
}) {
  if (query.isPending) return <SettingsSkeletonRows rows={skeletonRows} />;
  if (query.isError) {
    return (
      <SettingsInlineError onRetry={() => void query.refetch()}>
        {queryErrorMessage(query.error)}
      </SettingsInlineError>
    );
  }
  if (query.data === undefined || empty?.(query.data)) {
    return <SettingsEmpty action={emptyAction}>{emptyText}</SettingsEmpty>;
  }
  return <>{children(query.data)}</>;
}

export function Keycaps({ keys }: { keys: string | null }) {
  if (keys === null) return <span className="uw-settings-muted">未设置</span>;
  return (
    <span className="uw-keycaps">
      {displayKeyParts(keys).map((part, index) => (
        <kbd key={`${part}-${index}`} className="uw-keycap">{part}</kbd>
      ))}
    </span>
  );
}

export function displayKeyParts(keys: string): string[] {
  const isMac = isMacPlatform();
  return keys.split("+").map((part) => {
    if (part === "Meta") return "Mod";
    if (part === "Ctrl") return isMac ? "Control" : "Ctrl";
    return part;
  });
}

export function shortcutDisplayText(keys: string | null): string {
  if (keys === null) return "未设置";
  return displayKeyParts(keys).join("+");
}

/** 单行快捷键提示（外壳导航等紧凑场景）：平台化 Mod 并空格分隔；null 表示不展示。 */
export function shortcutHintText(keys: string | null): string | null {
  if (keys === null) return null;
  const isMac = isMacPlatform();
  return displayKeyParts(keys)
    .map((part) => (part === "Mod" ? (isMac ? "⌘" : "Ctrl") : part))
    .join(" ");
}

export function SettingsIconButton({ label, icon, disabled = false, onClick }: {
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="uw-settings-icon-btn"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {icon}
    </button>
  );
}
