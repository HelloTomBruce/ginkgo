"use client";

/**
 * HoverTooltip UI 原语（纯 CSS 悬浮提示，零运行时依赖）：
 * 不用 Radix/Portal/react-dom——可在**无宿主 react-dom 上下文的插件 IIFE**里
 * 安全使用（Radix 版 Tooltip 需要完整 react-dom，插件 shim 环境会崩）。
 *
 * 实现是 group-hover 即时显隐：无延迟（对比原生 title ~1s 浏览器延迟）、
 * 无 JS 状态；样式走主题 token（bg-card / border-border），亮暗跟随宿主。
 *
 * 定位注意：tooltip 面板相对容器绝对定位，**容器必须是定位元素**——position
 * 类（relative / absolute）由调用方声明，原语不预置（同元素 relative+absolute
 * 是同权重冲突，Tailwind 样式表里 relative 靠后恒胜，会破坏调用方定位）。
 * 常规用法 `relative inline-block`；绝对定位用法 `absolute top-x left-y w-z`。
 * 宿主侧有 overflow 裁剪的容器请自行放行或改用 Radix 版 Tooltip（Portal 不受裁剪影响）。
 */
import React from "react";

export interface HoverTooltipProps {
  /** 提示内容（任意 ReactNode） */
  content: React.ReactNode;
  /** 弹出方位，默认 top */
  side?: "top" | "bottom" | "left" | "right";
  /** 触发容器的附加类（含定位/尺寸类，如 absolute left-[10%] w-[20%]） */
  className?: string;
  /** 触发容器的内联样式（如按比例定位的 left/width/background） */
  style?: React.CSSProperties;
  /** 提示面板附加类（覆盖宽度/换行等） */
  panelClassName?: string;
  children: React.ReactNode;
}

const SIDE_CLS: Record<NonNullable<HoverTooltipProps["side"]>, string> = {
  top: "bottom-full left-1/2 -translate-x-1/2 mb-1",
  bottom: "top-full left-1/2 -translate-x-1/2 mt-1",
  left: "right-full top-1/2 -translate-y-1/2 mr-1",
  right: "left-full top-1/2 -translate-y-1/2 ml-1",
};

export function HoverTooltip({
  content,
  side = "top",
  className,
  style,
  panelClassName,
  children,
}: HoverTooltipProps) {
  return (
    <span className={`group/hover-tooltip ${className ?? ""}`} style={style}>
      {children}
      <span
        role="tooltip"
        className={`pointer-events-none absolute z-[var(--z-panel)] hidden group-hover/hover-tooltip:block group-focus-within/hover-tooltip:block whitespace-nowrap rounded-md border border-border bg-card px-2 py-1 text-2xs text-foreground shadow-md ${SIDE_CLS[side]} ${panelClassName ?? ""}`}
      >
        {content}
      </span>
    </span>
  );
}
