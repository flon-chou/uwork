import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ModelIcon } from "../ModelIcon";

describe("ModelIcon", () => {
  it("渲染品牌图片并保持装饰语义与固定尺寸", () => {
    render(<ModelIcon iconUrl="https://cloud.test/model-icons/deepseek.svg" size={24} />);

    const image = screen.getByAltText("");
    expect(image).toHaveAttribute("src", "https://cloud.test/model-icons/deepseek.svg");
    expect(image).toHaveAttribute("aria-hidden", "true");
    expect(image).toHaveAttribute("width", "24");
    expect(image).toHaveAttribute("height", "24");
  });

  it("品牌图片加载期间先显示通用图标，成功后替换且不留空白", () => {
    const { container } = render(
      <ModelIcon iconUrl="https://cloud.test/model-icons/deepseek.svg" size={18} />,
    );

    expect(container.querySelector(".uw-model-icon")).toHaveAttribute("data-state", "loading");
    expect(container.querySelector(".anticon-robot")).not.toBeNull();
    expect(screen.getByAltText("")).not.toHaveClass("is-loaded");

    fireEvent.load(screen.getByAltText(""));
    expect(container.querySelector(".uw-model-icon")).toHaveAttribute("data-state", "loaded");
    expect(container.querySelector(".anticon-robot")).toBeNull();
    expect(screen.getByAltText("")).toHaveClass("is-loaded");
  });

  it("没有品牌图标时使用通用模型图标", () => {
    const { container } = render(<ModelIcon iconUrl={null} />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".anticon-robot")).not.toBeNull();
  });

  it("品牌图片加载失败后回退，切换地址后重新尝试", () => {
    const { container, rerender } = render(
      <ModelIcon iconUrl="https://cloud.test/model-icons/broken.svg" />,
    );
    fireEvent.error(screen.getByAltText(""));
    expect(container.querySelector(".anticon-robot")).not.toBeNull();

    rerender(<ModelIcon iconUrl="https://cloud.test/model-icons/deepseek.svg" />);
    expect(screen.getByAltText("")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
  });

  it("自定义模型回退到 API 图标", () => {
    const { container } = render(<ModelIcon iconUrl={null} custom />);

    expect(container.querySelector(".anticon-api")).not.toBeNull();
  });

  it("图标底透明适配主题，不再铺固定白底", () => {
    const css = readFileSync(`${process.cwd()}/src/renderer/src/components/models/model-icon.css`, "utf8");
    expect(css).toMatch(/\.uw-model-icon\s*\{[^}]*background:\s*transparent/s);
    expect(css).not.toMatch(/--uw-icon-plate-bg/);
  });
});
