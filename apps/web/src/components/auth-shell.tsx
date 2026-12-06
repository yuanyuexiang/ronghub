import Link from "next/link";
import { Zap } from "lucide-react";
import type { ReactNode } from "react";

const BRAND = "福州市充电监管平台";

/** Navy brand panel shared by the sign-in, SMS, recovery and staff application pages. */
export function AuthIntro({ titleAs = "p" }: { titleAs?: "h1" | "p" }) {
  const Title = titleAs;
  return (
    <section className="intro" aria-label="平台介绍">
      <Link className="brand auth-brand" href="/portal">
        <Zap aria-hidden="true" />
        <span>
          {BRAND}
          <small>统一身份认证</small>
        </span>
      </Link>
      <p className="eyebrow">FUZHOU · CHARGING SUPERVISION</p>
      <Title className="intro-title">
        充电设施全生命周期
        <br />
        数字化监管
      </Title>
      <p>场站信息 · 运行监测 · 行业协同</p>
      <div className="intro-foot">场站接入 · 安全监管 · 行业协同</div>
    </section>
  );
}

/**
 * The sign-in page layout (design-system/MASTER.md 6: one brand name): brand panel on the
 * left, the page's own task on the right. Below 600px only the task is shown.
 */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main className="login auth-shell">
      <AuthIntro />
      <section className="auth-shell-main">{children}</section>
    </main>
  );
}
