import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Login } from "../Login";
import { Register } from "../Register";
import { Forgot } from "../Forgot";
import { authStore } from "../../authStore";

function renderLogin() {
  const login = vi.fn().mockResolvedValue({
    status: 200, body: { account_id: "account-a", session_persistence: "memory_only" },
  });
  vi.stubGlobal("uwork", {
    auth: {
      getAuthConfig: () => Promise.resolve({ status: 200, body: {
        version: 1,
        login_methods: { email_password: true, phone_password: false, wechat: false },
        registration: { email: true, open_registration: true, email_domain_allowlist: [], human_verification: "none" },
        login_page: { default_method: "email_password", method_order: ["email_password"] },
      } }),
      getLastAccount: () => Promise.resolve({ email: "user@example.com" }),
      login,
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><Login /></MemoryRouter></QueryClientProvider>);
  return { login };
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("登录记忆", () => {
  it("自动回填真实邮箱且密码为空", async () => {
    renderLogin();
    expect(await screen.findByLabelText("邮箱")).toHaveValue("user@example.com");
    expect(screen.getByLabelText("密码")).toHaveValue("");
  });

  it("安全存储不可用时明确提示仅本次登录有效", async () => {
    const { login } = renderLogin();
    const email = await screen.findByLabelText("邮箱");
    await userEvent.type(screen.getByLabelText("密码"), "sun-lamp-harbor");
    await userEvent.click(screen.getByRole("button", { name: /登\s*录/ }));
    await waitFor(() => expect(login).toHaveBeenCalledWith({
      email: "user@example.com", password: "sun-lamp-harbor",
    }));
    expect(await screen.findByText("仅本次登录有效")).toBeInTheDocument();
    expect(authStore.get()?.email).toBe("user@example.com");
  });

  it.each([
    ["注册", Register, "邮箱"],
    ["找回密码", Forgot, "注册邮箱"],
  ] as const)("%s 页同样回填上次邮箱", async (_name, Page, label) => {
    vi.stubGlobal("uwork", { auth: {
      getLastAccount: () => Promise.resolve({ email: "user@example.com" }),
      requestCode: vi.fn(), register: vi.fn(), reset: vi.fn(),
    } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><Page /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByLabelText(label)).toHaveValue("user@example.com");
  });
});
