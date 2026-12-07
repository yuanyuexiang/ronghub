"use client";

import Link from "next/link";
import { Star, Zap, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

/**
 * The three sign-in sides from the prototype (监管登录 uw95egDLq, 运营商登录 FOZ-GCqdF-y,
 * 协会登录 pOxJ8wnhu). Each keeps its own subsystem name, introduction and registration link
 * (decided 2026-12-06). Signing in still opens the workspace of the account's actual role.
 */
export type LoginEntry = "regulator" | "operator" | "association";

type EntryContent = {
  label: string;
  brand: string;
  subtitle: string;
  icon: LucideIcon;
  title: [string, string];
  description: string;
  tags: string[];
  register: { href: string; text: string };
  note?: string;
};

export const LOGIN_ENTRIES: Record<LoginEntry, EntryContent> = {
  regulator: {
    label: "监管端",
    brand: "福州监管平台",
    subtitle: "福州市新能源汽车充电基础设施监管系统 · 监管端",
    icon: Zap,
    title: ["充电设施全生命周期", "数字化监管"],
    description:
      "面向发改、能源主管部门的一体化监管工作台，覆盖接入备案、验收核查、投运核销、运行监管与补贴发放全流程闭环。",
    tags: ["接入备案", "验收核查", "投运核销", "运行监管", "补贴闭环"],
    register: { href: "/staff-register?role=regulator", text: "申请注册监管账号" },
  },
  operator: {
    label: "运营商端",
    brand: "充电设施运营服务平台",
    subtitle: "福州市新能源汽车充电基础设施 · 运营商端",
    icon: Zap,
    title: ["充电运营企业", "一站式服务平台"],
    description:
      "面向充电运营商的一体化运营工作台，覆盖场站接入、验收备案、补贴申报与星级评价全流程。",
    tags: ["场站接入", "验收备案", "补贴申报", "星级评价"],
    register: { href: "/register", text: "申请注册运营商账号" },
  },
  association: {
    label: "协会端",
    brand: "充电设施星级评价服务平台",
    subtitle: "福州市新能源汽车充电基础设施 · 协会端",
    icon: Star,
    title: ["充换电场站星级", "评价服务平台"],
    description:
      "面向行业协会的星级评价工作台，覆盖评价指标配置、企业申报接收、数据支撑、专家评审、结果管理与公示协同全流程。",
    tags: ["指标配置", "申报接收", "数据支撑", "专家评审", "结果公示"],
    register: { href: "/staff-register?role=association", text: "申请注册协会账号" },
    note: "协会内部账号，没有协会账号请向监管管理员申请。",
  },
};

const ENTRY_KEY = "ronghub.login.entry";

export function asLoginEntry(value: string | null | undefined): LoginEntry | null {
  return value === "regulator" || value === "operator" || value === "association" ? value : null;
}

/** Remember the side an account belongs to, so the plain address shows it next time. */
export function rememberLoginEntry(value: string | null | undefined) {
  const entry = asLoginEntry(value);
  if (!entry) return;
  try {
    window.localStorage.setItem(ENTRY_KEY, entry);
  } catch {
    // Storage may be unavailable; the plain address then shows the regulator side.
  }
}

/**
 * The sign-in side for this page: `?entry=` (or `?role=` on the staff application page), then
 * the side last used in this browser, then 监管端.
 */
export function useLoginEntry(param = "entry"): {
  entry: LoginEntry;
  explicit: boolean;
  setEntry: (entry: LoginEntry) => void;
} {
  const [state, setState] = useState<{ entry: LoginEntry; explicit: boolean }>({
    entry: "regulator",
    explicit: false,
  });
  useEffect(() => {
    const requested = asLoginEntry(new URLSearchParams(window.location.search).get(param));
    let remembered: LoginEntry | null = null;
    try {
      remembered = asLoginEntry(window.localStorage.getItem(ENTRY_KEY));
    } catch {
      // Ignore unavailable storage.
    }
    setState({ entry: requested ?? remembered ?? "regulator", explicit: Boolean(requested) });
  }, [param]);
  return { ...state, setEntry: (entry) => setState({ entry, explicit: false }) };
}

/** Navy introduction panel of one sign-in side. */
export function AuthIntro({
  entry,
  titleAs = "p",
  children,
}: {
  entry: LoginEntry;
  titleAs?: "h1" | "p";
  children?: ReactNode;
}) {
  const content = LOGIN_ENTRIES[entry];
  const Title = titleAs;
  const Icon = content.icon;
  return (
    <section className="intro" aria-label={`${content.brand}介绍`} data-entry={entry}>
      <Link className="brand auth-brand" href="/portal">
        <span className="auth-brand-mark" aria-hidden="true">
          <Icon />
        </span>
        <span>
          {content.brand}
          <small>{content.subtitle}</small>
        </span>
      </Link>
      <div className="intro-copy">
        {children ?? (
          <>
            <Title className="intro-title">
              {content.title[0]}
              <br />
              {content.title[1]}
            </Title>
            <p className="intro-description">{content.description}</p>
            <ul className="intro-tags" aria-label="业务范围">
              {content.tags.map((tag) => (
                <li key={tag}>{tag}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

/** Sign-in page layout: the side's introduction on the left, the task on the right. */
export function AuthShell({
  entry,
  intro,
  children,
}: {
  entry: LoginEntry;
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
