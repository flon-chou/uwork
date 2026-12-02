/**
 * 认证页共享布局：左品牌面（纸底＋主色/品牌青淡极光）＋右表单面。
 * 品牌叙事与表单同走 token，不做例外面；窄窗收起品牌面。
 */

import { AppstoreOutlined, FileTextOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import { BrandMark } from "./BrandMark";
import "./auth.css";

const FEATURES = [
  { icon: <SafetyCertificateOutlined />, text: "本地内核 · 文档本地解析" },
  { icon: <FileTextOutlined />, text: "公文口径 · 模板沉淀" },
  { icon: <AppstoreOutlined />, text: "能力市场 · 按需装配" },
];

export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <div className="uw-auth">
      <div className="uw-auth-top uw-drag" />
      <aside className="uw-auth-brand">
        <span className="uw-auth-aurora uw-auth-aurora-a" aria-hidden="true" />
        <span className="uw-auth-aurora uw-auth-aurora-b" aria-hidden="true" />
        <div className="uw-auth-brand-row">
          <BrandMark size={30} />
          <span className="uw-auth-brand-name">UWork</span>
        </div>
        <h2 className="uw-auth-tagline">
          政务文档，
          <br />
          <span className="uw-auth-tagline-accent">整理有序。</span>
        </h2>
        <div className="uw-auth-feats">
          {FEATURES.map((f) => (
            <div key={f.text} className="uw-auth-feat">
              <span className="uw-auth-feat-icon">{f.icon}</span>
              {f.text}
            </div>
          ))}
        </div>
        <div className="uw-auth-brand-foot">UWork · 桌面 Agent 平台</div>
      </aside>
      <main className="uw-auth-form-side">
        <span className="uw-auth-watermark" aria-hidden="true">
          <BrandMark size={150} />
        </span>
        <div className="uw-auth-form">
          <h1 className="uw-auth-title">{title}</h1>
          {subtitle && <p className="uw-auth-sub">{subtitle}</p>}
          {children}
        </div>
      </main>
    </div>
  );
}