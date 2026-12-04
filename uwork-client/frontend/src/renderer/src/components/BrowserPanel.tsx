/** 内置浏览器面板：地址栏只放行 http(s)，非法输入显式报错不导航。

- webview 固定 uwork-browser 分区；不注入 preload 或任何桥，挂载面由主进程
  will-attach-webview 守卫收口（剥预加载、禁 Node、地址限 http(s)）。
- 空态提示输入地址；加载失败按主帧失败显式展示错误码与描述。
*/

import { useEffect, useRef, useState } from "react";
import { Button, Input } from "antd";
import { ArrowLeftOutlined, ArrowRightOutlined, ReloadOutlined } from "@ant-design/icons";

interface WebviewElement extends HTMLElement {
  goBack(): void;
  goForward(): void;
  reload(): void;
}

interface DidFailLoadEvent extends Event {
  errorCode?: number;
  errorDescription?: string;
  validatedURL?: string;
  isMainFrame?: boolean;
}

interface LoadFailure {
  code: number;
  description: string;
  url: string;
}

const PARTITION = "uwork-browser";

/** 地址归一化：仅接受完整 http(s) 地址；其余返回 null 由调用方显式报错。 */
function normalizeAddress(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function BrowserPanel() {
  const [input, setInput] = useState("");
  const [src, setSrc] = useState<string | null>(null);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<LoadFailure | null>(null);
  const webviewRef = useRef<WebviewElement | null>(null);

  useEffect(() => {
    const view = webviewRef.current;
    if (!view) return;
    const handleFail = (event: Event): void => {
      const detail = event as DidFailLoadEvent;
      if (detail.isMainFrame === false) return;
      setLoadError({
        code: detail.errorCode ?? -1,
        description: detail.errorDescription ?? "未知错误",
        url: detail.validatedURL ?? src ?? "",
      });
    };
    const handleStart = (): void => setLoadError(null);
    view.addEventListener("did-fail-load", handleFail);
    view.addEventListener("did-start-loading", handleStart);
    return () => {
      view.removeEventListener("did-fail-load", handleFail);
      view.removeEventListener("did-start-loading", handleStart);
    };
  }, [src]);

  const submitAddress = (): void => {
    const normalized = normalizeAddress(input);
    if (normalized === null) {
      setAddressError("仅支持 http/https 网址，请输入完整地址后重试");
      return;
    }
    setAddressError(null);
    setLoadError(null);
    setSrc(normalized);
  };

  const callWebview = (action: "goBack" | "goForward" | "reload"): void => {
    webviewRef.current?.[action]();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px" }}>
        <Button
          aria-label="后退"
          icon={<ArrowLeftOutlined />}
          disabled={src === null}
          onClick={() => callWebview("goBack")}
        />
        <Button
          aria-label="前进"
          icon={<ArrowRightOutlined />}
          disabled={src === null}
          onClick={() => callWebview("goForward")}
        />
        <Button
          aria-label="刷新"
          icon={<ReloadOutlined />}
          disabled={src === null}
          onClick={() => callWebview("reload")}
        />
        <Input
          aria-label="地址栏"
          placeholder="输入网址，如 https://example.com"
          value={input}
          status={addressError === null ? undefined : "error"}
          onChange={(event) => setInput(event.target.value)}
          onPressEnter={submitAddress}
        />
        <Button type="primary" onClick={submitAddress}>
          前往
        </Button>
      </div>
      {addressError === null ? null : (
        <div
          role="alert"
          style={{ padding: "0 12px 8px", color: "var(--uw-status-error-text)", fontSize: 12 }}
        >
          {addressError}
        </div>
      )}
      {loadError === null ? null : (
        <div
          role="alert"
          style={{ padding: "0 12px 8px", color: "var(--uw-status-error-text)", fontSize: 12 }}
        >
          页面加载失败：{loadError.description}（{loadError.code}） {loadError.url}
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        {src === null ? (
          <div
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--uw-text-secondary)",
              background: "var(--uw-bg-container)",
              fontSize: 13,
            }}
          >
            输入网址开始浏览
          </div>
        ) : (
          <webview
            ref={webviewRef}
            partition={PARTITION}
            src={src}
            style={{ flex: 1, width: "100%", border: "none" }}
          />
        )}
      </div>
    </div>
  );
}