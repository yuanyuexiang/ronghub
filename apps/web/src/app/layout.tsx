import type { Metadata } from "next";
import "./tokens.css";
import "./base.css";
import "./globals.css";
import "./civic-theme.css";
import "./refined-workspace.css";
import "./controls.css";
import "./ui.css";
import "./list-kit.css";
import "./shell.css";
import "./patterns.css";
import "./operator-registration.css";
import "./operator-workbench.css";
import "./pages.css";
import "./auth-layout.css";
import { DialogFocus } from "../components/ui/dialog-focus";
export const metadata: Metadata = { title: "福州市充电监管平台" };
export default function Layout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body className="refined-workspace">
        {children}
        <DialogFocus />
      </body>
    </html>
  );
}
