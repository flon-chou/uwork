import { render, screen } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import AppRouter from "../AppRouter";

afterEach(() => {
  window.history.replaceState({}, "", "/");
  vi.restoreAllMocks();
});

describe("AppRouter", () => {
  it("文件协议使用 HashRouter，渲染哈希内的应用路由", () => {
    window.history.replaceState({}, "", "/#/library");
    render(
      <AppRouter protocol="file:">
        <Routes>
          <Route path="/" element={<div>首页</div>} />
          <Route path="/library" element={<div>我的能力</div>} />
        </Routes>
      </AppRouter>,
    );
    expect(screen.getByText("我的能力")).toBeInTheDocument();
  });

  it("HTTP 预览继续使用 BrowserRouter", () => {
    window.history.replaceState({}, "", "/library");
    render(
      <AppRouter protocol="http:">
        <Routes>
          <Route path="/" element={<div>首页</div>} />
          <Route path="/library" element={<div>我的能力</div>} />
        </Routes>
      </AppRouter>,
    );
    expect(screen.getByText("我的能力")).toBeInTheDocument();
  });
});
