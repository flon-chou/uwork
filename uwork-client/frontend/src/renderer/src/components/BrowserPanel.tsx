/** 内置浏览器面板（设计 §13.10）：作为顶层 tab 内容，地址栏行在上＋网页 tab 行在下＋单一 webview。

- 网页 tab 由 store 承载（新建/关闭/切换保留各自地址）；地址栏只放行 http(s)，
  回车提交（无「前往」钮），非法输入显式报错不导航；关最后一个网页保留顶层 tab（内部空态）；
- 后退/前进/刷新为细线文本钮（2026-12-05 走查对齐参考图）；
- 单 webview 最小实现：切页按 tab key 重挂载并加载该页地址，各页浏览历史与滚动
  不保留；页内导航经 did-navigate 回写 store 地址；webview 宽高随面板自适应；
- webview 固定 uwork-browser 分区；不注入 preload 或任何桥，挂载面由主进程
  will-attach-webview 守卫收口（剥预加载、禁 Node、地址限 http(s)）。
*/

import { useEffect, useRef, useState } from "react";
import { Button, Collapse, Input, Tooltip } from "antd";
import {
  CloseOutlined, LeftOutlined, PlusOutlined, ReloadOutlined, RightOutlined,
} from "@ant-design/icons";
import { useAttachmentPanel } from "./attachmentPanelStore";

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

interface DidNavigateEvent extends Event {
  url?: string;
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
  const {
    browser, openBrowserPage, setBrowserPageUrl, activateBrowserPage, closeBrowserPage,
  } = useAttachmentPanel();
  const activePage = browser.pages.find((page) => page.key === browser.activeKey);
  const activeKey = activePage?.key ?? null;
  const activeUrl = activePage?.url ?? "";
  const [input, setInput] = useState(activeUrl);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<LoadFailure | null>(null);
  const webviewRef = useRef<WebviewElement | null>(null);

  // 切页或地址回写（含页内导航）时同步地址栏；正在输入不受影响
  useEffect(() => {
    setInput(activeUrl);
  }, [activeKey, activeUrl]);

  useEffect(() => {
    setAddressError(null);
    setLoadError(null);
  }, [activeKey]);

  useEffect(() => {
    const view = webviewRef.current;
    if (!view || activeKey === null) return undefined;
    const handleFail = (event: Event): void => {
      const detail = event as DidFailLoadEvent;
      if (detail.isMainFrame === false) return;
      setLoadError({
        code: detail.errorCode ?? -1,
        description: detail.errorDescription ?? "未知错误",
        url: detail.validatedURL ?? activeUrl,
      });
    };
    const handleStart = (): void => setLoadError(null);
    const handleNavigate = (event: Event): void => {
      const detail = event as DidNavigateEvent;
      if (typeof detail.url === "string") setBrowserPageUrl(activeKey, detail.url);
    };
    view.addEventListener("did-fail-load", handleFail);
    view.addEventListener("did-start-loading", handleStart);
    view.addEventListener("did-navigate", handleNavigate);
    return () => {
      view.removeEventListener("did-fail-load", handleFail);
      view.removeEventListener("did-start-loading", handleStart);
      view.removeEventListener("did-navigate", handleNavigate);
    };
  }, [activeKey, activeUrl, setBrowserPageUrl]);

  const submitAddress = (): void => {
    const normalized = normalizeAddress(input);
    if (normalized === null) {
      setAddressError("仅支持 http/https 网址，请输入完整地址后重试");
      return;
    }
    setAddressError(null);
    setLoadError(null);
    if (activeKey === null) {
      openBrowserPage(normalized);
      return;
    }
    setBrowserPageUrl(activeKey, normalized);
  };

  const callWebview = (action: "goBack" | "goForward" | "reload"): void => {
    webviewRef.current?.[action]();
  };

  return (
    <div className="uw-browser-root">
      <div className="uw-browser-bar">
        <Tooltip title="后退">
          <Button
            type="text"
            size="small"
            aria-label="后退"
            disabled={activeUrl === ""}
            onClick={() => callWebview("goBack")}
          >
            <LeftOutlined />
          </Button>
        </Tooltip>
        <Tooltip title="前进">
          <Button
            type="text"
            size="small"
            aria-label="前进"
            disabled={activeUrl === ""}
            onClick={() => callWebview("goForward")}
          >
            <RightOutlined />
          </Button>
        </Tooltip>
        <Tooltip title="刷新">
          <Button
            type="text"
            size="small"
            aria-label="刷新"
            disabled={activeUrl === ""}
            onClick={() => callWebview("reload")}
          >
            <ReloadOutlined />
          </Button>
        </Tooltip>
        <Input
          aria-label="地址栏"
          placeholder="输入网址，如 https://example.com"
          value={input}
          status={addressError === null ? undefined : "error"}
          onChange={(event) => setInput(event.target.value)}
          onPressEnter={submitAddress}
        />
      </div>
      {addressError === null ? null : (
        <div role="alert" className="uw-browser-alert">
          {addressError}
        </div>
      )}
      {loadError === null ? null : (
        <div role="alert" className="uw-browser-alert">
          <span>页面加载失败，请检查网络或地址后重试</span>
          <Collapse
            size="small"
            items={[{
              key: "detail",
              label: "技术详情",
              children: (
                <code>
                  {`${loadError.description}（${loadError.code}） ${loadError.url}`}
                </code>
              ),
            }]}
          />
        </div>
      )}
      <div className="uw-doc-tabbar uw-browser-tabbar">
        <div className="uw-doc-tab-list" role="tablist" aria-label="网页标签">
          {browser.pages.map((page) => (
            <div key={page.key} className={`uw-doc-tab${page.key === browser.activeKey ? " is-active" : ""}`}>
              <button
                type="button"
                role="tab"
                aria-selected={page.key === browser.activeKey}
                className="uw-doc-tab-label"
                title={page.url || page.title}
                onClick={() => activateBrowserPage(page.key)}
              >
                {page.title}
              </button>
              <button
                type="button"
                className="uw-doc-tab-close"
                aria-label={`关闭${page.title}`}
                onClick={() => closeBrowserPage(page.key)}
              >
                <CloseOutlined />
              </button>
            </div>
          ))}
        </div>
        <div className="uw-doc-tab-actions">
          <Tooltip title="新建网页">
            <Button type="text" size="small" aria-label="新建网页"
              onClick={() => openBrowserPage()}>
              <PlusOutlined />
            </Button>
          </Tooltip>
        </div>
      </div>
      <div className="uw-browser-body">
        {activeUrl === "" ? (
          <div className="uw-browser-empty">
            输入网址开始浏览
          </div>
        ) : (
          <webview
            key={activeKey ?? "empty"}
            ref={webviewRef}
            partition={PARTITION}
            src={activeUrl}
            className="uw-browser-frame"
          />
        )}
      </div>
    </div>
  );
}