"use client";

import React from "react";
import { Sparkles } from "lucide-react";
import type { PresetQueryView } from "@/hooks/usePresetQueries";
import { useLocale } from "@/i18n";

/**
 * 欢迎空态（**纯 UI，不落库**）。
 *
 * 设计契约（欢迎态模型）：
 * - 没有会话 / 会话还没有任何消息时由宿主渲染，**不创建会话**也不写欢迎语。
 *   历史缺陷：欢迎语曾被当成首条 assistant 消息写进会话文件，而首屏客户端
 *   应用注册表尚未就绪，结果把 registry 兜底文案（"应用注册表暂不可用…"）
 *   永久固化进了用户会话。欢迎语是界面，不是数据。
 * - 应用身份的显示必须等目录就绪（`state === "ready"`）：未就绪时 `activeApp`
 *   是宿主兜底定义，任何名字/文案都不是用户的真实应用。
 * - 领域中立：文案一律取宿主词条 + 应用声明数据（welcomeMessage/presetQueries），
 *   本组件零应用语义、零硬编码文案。
 * - 推荐项只填入输入框、不直接发送（与侧栏推荐同语义，用户可改后自行提交）。
 */
export type WelcomeState = "loading" | "unavailable" | "ready";

export function WelcomeScreen({
  state,
  appName,
  welcomeMessage,
  presetQueries = [],
  onPresetSelect,
}: {
  /** 目录就绪态：ready 才渲染应用身份，loading/unavailable 渲染中性提示 */
  state: WelcomeState;
  /** 应用声明的名称（state=ready 时可信） */
  appName?: string;
  /** 应用声明的欢迎语（AppClientContract.welcomeMessage） */
  welcomeMessage?: string;
  /** 应用声明的推荐项（usePresetQueries 组装结果） */
  presetQueries?: PresetQueryView[];
  /** 推荐项选中回调：只填入输入框 */
  onPresetSelect?: (query: string) => void;
}) {
  const { t } = useLocale();

  if (state !== "ready") {
    return (
      <div
        data-testid="welcome-state"
        data-welcome-state={state}
        className="flex h-full flex-col items-center justify-center gap-2 px-6 pb-10 text-center"
      >
        {state === "loading" ? (
          <span className="text-sm text-foreground-faint">
            {t("chat.welcome.loading")}
          </span>
        ) : (
          <span className="max-w-md text-sm leading-relaxed text-foreground-subtle">
            {t("chat.welcome.unavailable")}
          </span>
        )}
      </div>
    );
  }

  const title = (appName ?? "").trim();
  const initial = title ? Array.from(title)[0] : "G";

  return (
    <div
      data-testid="welcome-state"
      data-welcome-state="ready"
      className="animate-surface-appear flex h-full flex-col items-center justify-center px-6 pb-10 text-center"
    >
      <div
        aria-hidden="true"
        className="flex h-12 w-12 items-center justify-center rounded-2xl border border-brand-border bg-brand-soft text-lg font-semibold text-brand-fg-strong"
      >
        {initial}
      </div>
      <h1 className="mt-4 text-xl font-semibold text-foreground-strong">
        {title}
      </h1>
      {welcomeMessage ? (
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-foreground-subtle">
          {welcomeMessage}
        </p>
      ) : null}

      {presetQueries.length > 0 && onPresetSelect ? (
        <div className="mt-6 w-full max-w-2xl">
          <p className="text-11 font-medium tracking-wide text-foreground-faint">
            {t("chat.welcome.presets")}
          </p>
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {presetQueries.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onPresetSelect(preset.query)}
                title={preset.query}
                className="rounded-full border border-border bg-card px-3.5 py-1.5 text-xs text-foreground-subtle transition-colors duration-quick hover:border-brand-border hover:bg-brand-soft hover:text-foreground-strong cursor-pointer"
              >
                {preset.title}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <p className="mt-8 flex items-center gap-1.5 text-11 text-foreground-faint">
        <Sparkles aria-hidden="true" className="h-3 w-3 shrink-0 text-gold-fg" />
        <span>{t("chat.welcome.hint")}</span>
      </p>
    </div>
  );
}
