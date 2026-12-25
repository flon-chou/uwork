import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Login } from "../Login";
import { Register } from "../Register";
import { Forgot } from "../Forgot";
import InvitedRegister from "../InvitedRegister";
import { authStore } from "../../authStore";

const config = { status: 200, body: { version: 1, login_methods: { email_password: true, phone_password: false, wechat: false }, registration: { email: true, open_registration: true, email_domain_allowlist: [], human_verification: "none" }, login_page: { default_method: "email_password", method_order: ["email_password", "wechat"] } } };
function wrap(ui: React.ReactNode) { const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); return render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>); }
afterEach(() => { vi.unstubAllGlobals(); authStore.set(null); authStore.setRestoreStatus("idle"); });

describe("认证表单", () => {
  it("单一登录方式不渲染页签与未开放提示", async () => {
    vi.stubGlobal("uwork", { auth: { getAuthConfig: () => Promise.resolve(config), getLastAccount: () => Promise.resolve({ email: null }) } });
    wrap(<Login />);
    expect(await screen.findByLabelText("邮箱")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByText(/暂未开放/)).toBeNull();
  });

  it("设备登记失败按错误码文案提示且登录按钮可重试", async () => {
    vi.stubGlobal("uwork", {
      auth: {
        getAuthConfig: () => Promise.resolve(config),
        getLastAccount: () => Promise.resolve({ email: "a@example.com" }),
        login: () => Promise.resolve({
          status: 502, body: { code: "DEVICE_REGISTRATION_FAILED", message: "设备身份登记失败" },
        }),
      },
    });
    wrap(<Login />);
    fireEvent.change(await screen.findByLabelText("密码"), { target: { value: "password" } });
    fireEvent.click(screen.getByRole("button", { name: /登\s*录/ }));
    expect(await screen.findByText("设备身份初始化或登记失败，请重试。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /登\s*录/ })).toBeEnabled();
  });

  it("登录异常恢复按钮并提示", async () => {
    vi.stubGlobal("uwork", { auth: { getAuthConfig: () => Promise.resolve(config), getLastAccount: () => Promise.resolve({ email: "a@example.com" }), login: () => Promise.reject(new Error("offline")) } });
    wrap(<Login />);
    fireEvent.change(await screen.findByLabelText("密码"), { target: { value: "password" } });
    fireEvent.click(screen.getByRole("button", { name: /登\s*录/ }));
    expect(await screen.findByText(/登录失败/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /登\s*录/ })).toBeEnabled();
  });

  it("注册不回填上个邮箱，验证码有已发送反馈", async () => {
    const requestCode = vi.fn().mockResolvedValue({ status: 200, body: {} });
    vi.stubGlobal("uwork", { auth: { getLastAccount: () => Promise.resolve({ email: "old@example.com" }), requestCode, register: vi.fn() } });
    wrap(<Register />);
    expect(await screen.findByLabelText("邮箱")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("邮箱"), { target: { value: "new@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));
    expect(await screen.findByText(/验证码已发送/)).toBeInTheDocument();
    expect(requestCode).toHaveBeenCalledWith("new@example.com");
  });

  it("找回密码先发邮件，再显示重置表单且只有一个主按钮", async () => {
    vi.stubGlobal("uwork", { auth: { getLastAccount: () => Promise.resolve({ email: null }), reset: vi.fn().mockResolvedValue({ status: 200, body: {} }), resetConfirm: vi.fn() } });
    wrap(<Forgot />);
    fireEvent.change(await screen.findByLabelText("注册邮箱"), { target: { value: "a@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "发送重置邮件" }));
    expect(await screen.findByLabelText("邮件中的重置令牌")).toBeInTheDocument();
    expect(screen.getAllByRole("button").filter((button) => button.className.includes("ant-btn-primary"))).toHaveLength(1);
  });

  it("已登录接受邀请失败有提示", async () => {
    authStore.set({ accountId: "account-a", email: "a@example.com" });
    authStore.setRestoreStatus("restored");
    vi.stubGlobal("uwork", { invite: { accept: vi.fn().mockResolvedValue({ status: 409, body: { code: "ORG_SEAT_FULL" } }), registerInvited: vi.fn() } });
    wrap(<InvitedRegister token="invite-a" />);
    expect(await screen.findByText(/组织席位已满/)).toBeInTheDocument();
  });

  it("邀请邮箱不一致给业务说明与换号引导，主文案不回显错误码", async () => {
    authStore.set({ accountId: "account-a", email: "a@example.com" });
    authStore.setRestoreStatus("restored");
    vi.stubGlobal("uwork", {
      invite: {
        accept: vi.fn().mockResolvedValue({ status: 409, body: { code: "INVITATION_EMAIL_MISMATCH" } }),
        registerInvited: vi.fn(),
      },
    });
    wrap(<InvitedRegister token="invite-a" />);
    expect(await screen.findByText("邀请邮箱与当前登录账号不一致。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /切换账号/ })).toBeInTheDocument();
    expect(screen.queryByText(/INVITATION_EMAIL_MISMATCH/)).toBeNull();
  });
});

describe("注册提交失败恢复（T14/C9）", () => {
  it("注册空提交聚焦首个错误字段", async () => {
    vi.stubGlobal("uwork", { auth: { getLastAccount: () => Promise.resolve({ email: null }) } });
    wrap(<Register />);
    await screen.findByLabelText("邮箱");
    await userEvent.click(screen.getByRole("button", { name: "注册并登录" }));
    await waitFor(() => expect(screen.getByLabelText("邮箱")).toHaveFocus());
    expect(screen.getByText("请输入邮箱")).toBeInTheDocument();
  });
});
