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

  it("内联样式保留同文档片段与内嵌图片引用，外链/相对地址继续剥离", () => {
    const host = document.createElement("div");
    host.innerHTML = [
      "<div class=\"a\" style=\"background-image: url('data:image/png;base64,AAAA'); clip-path: url(#clip-1); mask-image: url(#m0)\"></div>",
      "<div class=\"b\" style=\"background: url(https://evil.example/a.png)\"></div>",
      "<div class=\"c\" style=\"background: url(//evil.example/b.png)\"></div>",
      "<div class=\"d\" style=\"background: url(relative.png)\"></div>",
      "<style>.e{background-image:url(data:image/png;base64,BBBB);clip-path:url(#m1)}.f{background:url(https://evil.example/c.png)}</style>",
    ].join("");
    sanitizeRenderedDom(host);
    const a = host.querySelector(".a")?.getAttribute("style") ?? "";
    expect(a).toContain("data:image/png;base64,AAAA");
    expect(a).toContain("url(#clip-1)");
    expect(a).toContain("url(#m0)");
    for (const cls of ["b", "c", "d"]) {
      const style = host.querySelector(`.${cls}`)?.getAttribute("style") ?? "";
      expect(style).not.toContain("evil.example");
      expect(style).not.toContain("relative.png");
      expect(style).not.toMatch(/url\s*\(/i);
    }
    const styleText = host.querySelector("style")?.textContent ?? "";
    expect(styleText).toContain("data:image/png;base64,BBBB");
    expect(styleText).toContain("url(#m1)");
    expect(styleText).not.toContain("evil.example");
  });

  it("未闭合 url( 一律剥离，不残留可触发外链的 url 函数", () => {
    const host = document.createElement("div");
    host.innerHTML = [
      "<style>.a{background:url(https://evil.example/a.png}</style>",
      "<div class=\"b\" style=\"background: url(https://evil.example/b.png\"></div>",
      "<div class=\"c\" style=\"background: url('https://evil.example/c.png'\"></div>",
    ].join("");
    sanitizeRenderedDom(host);
    expect(host.querySelector("style")?.textContent ?? "").not.toMatch(/url\s*\(/i);
    expect(host.querySelector(".b")?.getAttribute("style") ?? "").not.toMatch(/url\s*\(/i);
    expect(host.querySelector(".c")?.getAttribute("style") ?? "").not.toMatch(/url\s*\(/i);
  });

  it("剥离外链 url() 后保持括号平衡，不吞掉后续声明", () => {
    const host = document.createElement("div");
    host.innerHTML = "<div class=\"p\" style=\"background:url(https://evil.example/a.png);color:red\"></div>";
    sanitizeRenderedDom(host);
    const style = host.querySelector(".p")?.getAttribute("style") ?? "";
    expect(style).not.toMatch(/url\s*\(/i);
    expect(style).toMatch(/color\s*:\s*red/);
    expect((style.match(/\(/g) ?? []).length).toBe((style.match(/\)/g) ?? []).length);
  });

  it("image-set 与 -webkit-image-set 在任意声明位置均被中和", () => {
    const host = document.createElement("div");
    host.innerHTML = [
      "<style>.a{background-image:image-set(\"https://evil.example/a.png\" 1x)}",
      ".b{background:-webkit-image-set(url(https://evil.example/b.png) 2x)}</style>",
    ].join("");
    sanitizeRenderedDom(host);
    const css = host.querySelector("style")?.textContent ?? "";
    expect(css).not.toMatch(/(?:-webkit-)?image-set\s*\(/i);
    expect(css).not.toMatch(/url\s*\(/i);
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
