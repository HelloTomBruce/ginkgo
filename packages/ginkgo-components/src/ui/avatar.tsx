"use client";

/**
 * Avatar 头像原语（领域中立，纯展示，零 Radix 依赖）：
 * 图片加载失败 / 未提供时回退到字符（取 name 首字符）或传入的
 * fallback 节点；三档尺寸（sm/default/lg）。图片经 next/image 的
 * 场景由消费侧自行组装（本组件用原生 img，插件 IIFE 也可用）。
 */
import * as React from "react";
import { cn } from "cn";

export interface AvatarProps {
  src?: string;
  alt?: string;
  /** 回退字符（缺省取 alt/name 首字符） */
  fallback?: React.ReactNode;
  size?: "sm" | "default" | "lg";
  className?: string;
}

const SIZE: Record<NonNullable<AvatarProps["size"]>, string> = {
  sm: "size-6 text-2xs",
  default: "size-8 text-xs",
  lg: "size-10 text-sm",
};

function Avatar({ src, alt, fallback, size = "default", className }: AvatarProps) {
  const [brokenBySrc, setBrokenBySrc] = React.useState<{ src?: string; broken: boolean }>({
    broken: false,
  });
  // 换图后重置失败态：渲染期对比调整（官方「adjust state on prop change」模式，
  // 避免 effect setState 的级联渲染）
  if (brokenBySrc.src !== src) {
    setBrokenBySrc({ src, broken: false });
  }
  const broken = brokenBySrc.src === src && brokenBySrc.broken;
  const showImage = src != null && !broken;
  const text =
    fallback ??
    (alt ? alt.trim().charAt(0).toUpperCase() : "");

  return (
    <span
      data-slot="avatar"
      data-size={size}
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full bg-brand-soft font-medium text-brand-fg",
        SIZE[size],
        className
      )}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element -- 插件 IIFE 场景用原生 img，next/image 归宿主自组装
        <img
          src={src}
          alt={alt ?? ""}
          onError={() => setBrokenBySrc({ src, broken: true })}
          className="size-full object-cover"
        />
      ) : (
        <span aria-hidden>{text}</span>
      )}
    </span>
  );
}

export { Avatar };
