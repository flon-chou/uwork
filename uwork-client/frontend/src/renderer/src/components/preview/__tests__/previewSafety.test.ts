import { describe, expect, it } from "vitest";
import { sanitizeHtmlFragment, sanitizeRenderedDom } from "../previewSafety";

describe("previewSafety（client-infra §11.7）", () => {
  it("office 容器：<style> 保留排版规则但剥 @import/url()/expression/behavior", () => {
    const host = document.createElement("div");
    host.innerHTML = [
      "<style>@import url(https://evil.example/a.css);",
      ' .p{left:10px;background:url("https://evil.example/b.png")}',
      " .q{width:expression(alert(1));behavior:url(x.htc)}</style>",
      '<div class="p" style="position: absolute; left: 12px; background: url(https://evil.example/c.png)">正文</div>',
    ].join("");
    sanitizeRenderedDom(host);
    const styleText = host.querySelector("style")?.textContent ?? "";
    expect(styleText).toContain(".p");
    expect(styleText).toContain("left:10px");
    expect(styleText).not.toMatch(/@import|url\s*\(|expression\s*\(|behavior/i);
    const div = host.querySelector("div");
    const styleAttr = div?.getAttribute("style") ?? "";
    expect(styleAttr).toContain("position: absolute");
    expect(styleAttr).toContain("left: 12px");
    expect(styleAttr).not.toMatch(/url\s*\(/i);
  });

  it("CSS 转义 url 与 xlink:href 外部引用被清除", () => {
    const host = document.createElement("div");
    host.innerHTML = [
      '<svg><image xlink:href="https://evil.example/a.png"></image>',
      '<use xlink:href="https://evil.example/b.svg"></use></svg>',
      "<style>.x{background:\\75 rl(https://evil.example/c.png)}</style>",
    ].join("");
    sanitizeRenderedDom(host);
    expect(host.innerHTML).not.toMatch(/xlink:href/i);
    expect(host.querySelector("style")?.textContent ?? "").not.toMatch(/url\s*\(/i);
    expect(host.innerHTML).not.toContain('xlink:href="https://evil.example');
  });

  it("Markdown/HTML 片段：<style> 整体移除、事件属性与 xlink:href 剥离", () => {
    const clean = sanitizeHtmlFragment(
      '<style>@import url(https://evil.example/a.css)</style>'
      + '<p onclick="alert(1)">正文</p>'
      + '<svg><a xlink:href="https://evil.example">x</a></svg>'
      + '<a href="https://ok.example">链接</a>',
    );
    expect(clean).not.toContain("<style");
    expect(clean).not.toContain("@import");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("xlink:href");
    expect(clean).not.toContain("evil.example");
    expect(clean).toContain('href="https://ok.example"');
  });
});
