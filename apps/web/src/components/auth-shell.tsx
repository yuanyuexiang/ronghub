import Link from "next/link";
import { Zap } from "lucide-react";
import type { ReactNode } from "react";

export function AuthIntro({
  entry,
  children,
}: {
  entry?: "operator";
  children?: ReactNode;
}) {
  const operatorRegistration = entry === "operator";
  const brand = operatorRegistration ? "充电设施运营服务平台" : "福州市充电监管平台";
  const subtitle = operatorRegistration
    ? "福州市新能源汽车充电基础设施 · 运营商端"
    : "新能源汽车充电基础设施";
  return (
    <section className="intro" aria-label={`${brand}介绍`}>
      <Link className="brand auth-brand" href="/portal">
        <span className="auth-brand-mark" aria-hidden="true">
          <Zap />
        </span>
        <span>
          {brand}
          <small>{subtitle}</small>
        </span>
      </Link>
      <div className="intro-copy">
        {children ?? <p className="intro-title">充电设施监管与运营服务</p>}
      </div>
    </section>
  );
}

export function AuthShell({
  entry,
  intro,
  children,
}: {
  entry?: "operator";
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="login auth-layout auth-shell">
      <AuthIntro entry={entry}>{intro}</AuthIntro>
      <section className="auth-shell-main">{children}</section>
    </main>
  );
}
