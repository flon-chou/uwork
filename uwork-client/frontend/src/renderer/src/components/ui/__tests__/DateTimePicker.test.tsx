import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DatePickerField, TimePickerField } from "../DateTimePicker";

describe("DateTimePicker 字段", () => {
  it("时间输入回车提交 HH:mm", async () => {
    const onChange = vi.fn();
    render(<TimePickerField label="测试时间" value="" onChange={onChange} />);
    const input = screen.getByLabelText("测试时间");
    await userEvent.type(input, "22:00");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("22:00"));
  });

  it("日期输入回车提交 YYYY-MM-DD", async () => {
    const onChange = vi.fn();
    render(<DatePickerField label="输入日期" value="" onChange={onChange} />);
    const input = screen.getByLabelText("输入日期");
    await userEvent.type(input, "2027-01-31");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("2027-01-31"));
  });

  it("日期面板点选提交 YYYY-MM-DD", async () => {
    const onChange = vi.fn();
    render(<DatePickerField label="测试日期" value="2026-12-30" onChange={onChange} />);
    const input = screen.getByLabelText("测试日期");
    expect(input).toHaveValue("2026-12-30");
    await userEvent.click(input);
    expect(document.querySelector(".ant-picker-dropdown")).not.toBeNull();
    const cell = document.querySelector<HTMLElement>('.ant-picker-cell[title="2026-12-15"]');
    expect(cell).not.toBeNull();
    await userEvent.click(cell as HTMLElement);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("2026-12-15"));
  });
});
