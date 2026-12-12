"use client";

import dynamic from "next/dynamic";
import { Suspense, useEffect } from "react";
import { syncDocumentLang } from "@/i18n";

const ChatDashboard = dynamic(() => import("@/components/ChatDashboard"), {
  ssr: false,
});

export default function Page() {
  // 服务端 layout 输出静态 lang="zh-CN"；界面语言在客户端确定后同步 `<html lang>`
  // （docs/i18n-plan.md §3.4：不做 cookie 注入，UI 本就 ssr:false）
  useEffect(() => {
    syncDocumentLang();
  }, []);

  return (
    <Suspense fallback={<div className="h-screen bg-surface-sunken" />}>
      <ChatDashboard />
    </Suspense>
  );
}
