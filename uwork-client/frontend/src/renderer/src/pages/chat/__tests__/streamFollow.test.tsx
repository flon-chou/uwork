import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useStreamFollow } from "../blocks/ProcessBlocks";

function Harness({ text, active }: { text: string; active: boolean }) {
  const followRef = useStreamFollow(active, text);
  return <pre ref={followRef} data-testid="stream">{text}</pre>;
}

describe("useStreamFollow", () => {
  it("流式增长贴底跟随；用户上翻后停止跟随", () => {
    const { rerender } = render(<Harness text="a" active />);
    const node = screen.getByTestId("stream");
    Object.defineProperty(node, "scrollHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(node, "clientHeight", { configurable: true, get: () => 50 });
    rerender(<Harness text="ab" active />);
    expect(node.scrollTop).toBe(100);
    node.scrollTop = 10;
    fireEvent.scroll(node);
    rerender(<Harness text="abc" active />);
    expect(node.scrollTop).toBe(10);
  });
});
