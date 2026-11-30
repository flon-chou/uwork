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
});
