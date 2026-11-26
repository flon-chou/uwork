import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { NotFound } from "../NotFound";

describe("NotFound", () => {
  it("使用含拖拽区的独立框架", () => {
    const { container } = render(<MemoryRouter><NotFound /></MemoryRouter>);
    expect(container.querySelector(".uw-drag")).not.toBeNull();
    expect(screen.getByText("页面不存在")).toBeInTheDocument();
    expect(container.querySelector(".ant-result-illustration")).toBeNull();
  });
});
