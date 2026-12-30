"use client";

import React from "react";
import { Send, Sparkles, Hammer, Square, Paperclip, X } from "lucide-react";
import { Hint } from "@ginkgolab/components/ui/hint";
import { useLocale } from "@/i18n";

export type InteractionMode = "plan" | "build";

/** 待发送图片附件（发送时统一上传换引用 URL，再作为 experimental_attachments 随消息发出） */
export interface ChatInputAttachment {
  /** 本地临时 id（缩略图 key） */
  id: string;
  file: File;
  /** 预览对象 URL */
  previewUrl: string;
  name: string;
}

interface ChatInputProps {
  input: string;
  isLoading: boolean;
  /** 会话档位（Plan 方案规划 / Build 直接构建）；唯一模式来源 */
  mode?: InteractionMode;
  /** 存在待响应交互卡（引导用户就地作答；自由回复兜底不变） */
  hasPendingInteraction?: boolean;
  onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onSubmit: (e: React.FormEvent<HTMLFormElement>, attachments: ChatInputAttachment[]) => void;
  onModeChange?: (mode: InteractionMode) => void;
  /** 中止/暂停当前生成 */
  onStop?: () => void;
  /** 当前模型是否支持视觉输入（false 时附件入口禁用并引导勾选模型配置） */
  visionSupported?: boolean;
  /** 图片附件上传中（禁用发送，防重复提交） */
  attachmentsUploading?: boolean;
  /** 可选注入模型选择器控件 */
  modelSwitcherNode?: React.ReactNode;
  /** 可选注入推理等级选择器控件（当选中深度思考模型时展示） */
  reasoningEffortNode?: React.ReactNode;
  /** 可选注入数据源选择器控件 */
  sourcePickerNode?: React.ReactNode;
  /** 可选注入上下文用量指示器 */
  contextUsageNode?: React.ReactNode;
}

/** 单条消息附件数量上限（服务端内联器同值门禁） */
const MAX_ATTACHMENTS = 4;

/** 自适应高度上限：约 6 行（24px 行高 + 余量），超出后内滚 */
const TEXTAREA_MAX_HEIGHT = 160;

/**
 * 客户端图片压缩（发送前降本：dataUri 进供应商上下文，越小越省）：
 * 长边 > maxEdge 时等比缩放并重编码 JPEG q0.85；未超限且 ≤2MB 原样返回。
 * 缩放重编码时先铺白底，避免带透明通道的 PNG 转 JPEG 出黑底。
 */
export async function compressImageFile(file: File, maxEdge = 2048): Promise<File> {
  if (typeof document === "undefined") return file;
  // createImageBitmap 在无解码能力环境（jsdom / 旧浏览器）不存在：同步抛错需 try 捕获
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  if (!bitmap) return file;
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  if (scale >= 1 && file.size <= 2 * 1024 * 1024) {
    bitmap.close();
    return file;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    return file;
  }
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((value) => resolve(value), "image/jpeg", 0.85)
  );
  if (!blob) return file;
  const base = file.name.replace(/\.[^.]*$/, "") || "image";
  return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
}

const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";

export function ChatInput({
  input,
  isLoading,
  mode = "plan",
  hasPendingInteraction = false,
  onChange,
  onSubmit,
  onModeChange,
  onStop,
  visionSupported,
  attachmentsUploading,
  modelSwitcherNode,
  reasoningEffortNode,
  sourcePickerNode,
  contextUsageNode,
}: ChatInputProps) {
  const { t } = useLocale();
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = React.useState<ChatInputAttachment[]>([]);
  const [dragOver, setDragOver] = React.useState(false);
  const currentMode: InteractionMode = mode;
  const isPlan = currentMode === "plan";
  const visionEnabled = visionSupported === true;

  const addFiles = React.useCallback(
    async (files: Iterable<File>) => {
      const images = Array.from(files).filter((file) =>
        IMAGE_ACCEPT.split(",").includes(file.type)
      );
      if (images.length === 0) return;
      const compressed = await Promise.all(images.map((file) => compressImageFile(file)));
      setAttachments((current) => {
        const room = MAX_ATTACHMENTS - current.length;
        if (room <= 0) return current;
        const next = compressed.slice(0, room).map((file) => ({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          previewUrl: URL.createObjectURL(file),
          name: file.name,
        }));
        return [...current, ...next];
      });
    },
    []
  );

  const removeAttachment = React.useCallback((id: string) => {
    setAttachments((current) => {
      const target = current.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return current.filter((item) => item.id !== id);
    });
  }, []);

  // 卸载时回收预览对象 URL
  React.useEffect(() => {
    return () => {
      setAttachments((current) => {
        for (const item of current) URL.revokeObjectURL(item.previewUrl);
        return current;
      });
    };
  }, []);

  const handleToggleMode = (targetMode?: InteractionMode) => {
    const nextMode = targetMode ?? (isPlan ? "build" : "plan");
    if (nextMode === currentMode) return;
    onModeChange?.(nextMode);
  };

  // 受控值变化（输入/清空/预设带入）后重算高度：先归零再取 scrollHeight 才会收缩
  const resize = React.useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, TEXTAREA_MAX_HEIGHT)}px`;
  }, []);

  React.useEffect(() => {
    resize();
  }, [input, resize]);

  // Enter 发送 / Shift+Enter 换行；中文输入法组词期间的 Enter（isComposing）不触发发送
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing &&
      !isLoading &&
      (input.trim() || attachments.length > 0)
    ) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  };

  // 粘贴图片：clipboard 里的 image 文件直接进附件区
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!visionEnabled) return;
    const files = Array.from(e.clipboardData.files).filter((file) => file.type.startsWith("image/"));
    if (files.length > 0) {
      e.preventDefault();
      void addFiles(files);
    }
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    // 空内容守卫由发送按钮 disabled 承担（fireEvent.submit 等程序化提交
    // 允许仅带 mode body 的空文本请求，守护测试锁定该语义）
    if (attachmentsUploading) return;
    onSubmit(e, attachments);
    setAttachments((current) => {
      for (const item of current) URL.revokeObjectURL(item.previewUrl);
      return [];
    });
  };

  return (
    <div className="no-print p-4 bg-card border-t border-border">
      <form onSubmit={handleSubmit} className="max-w-4xl mx-auto">
        {/* 输入框容器：边框/聚焦环在容器上，内部为 textarea + 底部工具行 */}
        <div
          className={`bg-surface-sunken/60 border rounded-2xl shadow-xs focus-within:ring-2 focus-within:ring-ring focus-within:border-ring transition-all ${
            dragOver ? "border-ring ring-2 ring-ring" : "border-border"
          }`}
          onDragOver={(e) => {
            if (!visionEnabled) return;
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            if (!visionEnabled) return;
            e.preventDefault();
            setDragOver(false);
            void addFiles(e.dataTransfer.files);
          }}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={onChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              isLoading
                ? t("chat.analyzing")
                : hasPendingInteraction
                  ? t("chat.input.placeholderInteraction")
                  : isPlan
                    ? t("chat.input.placeholderPlan")
                    : t("chat.input.placeholderBuild")
            }
            disabled={isLoading}
            className="w-full bg-transparent px-4 pt-3.5 pb-2 text-sm leading-6 placeholder:text-foreground-faint focus:outline-none resize-none disabled:opacity-50 overflow-y-auto"
            style={{ maxHeight: TEXTAREA_MAX_HEIGHT }}
          />
          {/* 待发送附件缩略图条 */}
          {attachments.length > 0 ? (
            <div className="flex items-center gap-2 px-4 pb-1.5 flex-wrap">
              {attachments.map((item) => (
                <div
                  key={item.id}
                  className="relative group rounded-lg border border-border overflow-hidden bg-card"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={item.previewUrl}
                    alt={item.name}
                    className="h-16 w-16 object-cover"
                  />
                  <button
                    type="button"
                    aria-label={t("chat.input.removeImage", { name: item.name })}
                    onClick={() => removeAttachment(item.id)}
                    className="absolute top-0.5 right-0.5 rounded-full bg-foreground/70 text-background p-1 -m-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-opacity cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
              <span className="text-2xs text-foreground-faint">
                {t("chat.input.attachmentHint", { max: MAX_ATTACHMENTS })}
              </span>
            </div>
          ) : null}
          {/* 底部工具行：左侧「Plan / Build 模式切换」+ 模型切换 + 数据源切换 + 上下文进度，右发送按钮 */}
          <div className="flex items-end justify-between px-3 pb-2.5 pt-2 gap-2">
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              {/* 附件入口：仅视觉模型放行；未声明时禁用并引导勾选模型配置 */}
              <Hint
                label={
                  visionEnabled
                    ? t("chat.input.addImageHint")
                    : t("chat.input.visionDisabledHint")
                }
              >
                <button
                  type="button"
                  aria-label={t("chat.input.addImage")}
                  disabled={!visionEnabled || isLoading}
                  onClick={() => fileInputRef.current?.click()}
                  className={`flex items-center h-8 px-2 rounded-lg border border-border/80 bg-surface-sunken text-xs transition-colors ${
                    visionEnabled
                      ? "text-foreground-subtle hover:text-foreground hover:bg-muted cursor-pointer"
                      : "text-foreground-faint/50 cursor-not-allowed opacity-50"
                  }`}
                >
                  <Paperclip className="w-3.5 h-3.5" />
                </button>
              </Hint>
              <input
                ref={fileInputRef}
                type="file"
                accept={IMAGE_ACCEPT}
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              {/* Plan / Build 模式选择器 */}
              <div
                className="flex items-center h-8 p-0.5 bg-surface-sunken border border-border/80 rounded-lg text-xs"
                role="group"
                aria-label={t("chat.input.modeSwitch")}
              >
                <Hint label={t("chat.input.planHint")}>
                  <button
                    type="button"
                    aria-label={t("chat.input.planAria")}
                    aria-pressed={isPlan}
                    onClick={() => handleToggleMode(isPlan ? "build" : "plan")}
                    className={`flex items-center h-full gap-1 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer select-none ${
                      isPlan
                        ? "bg-card text-brand-fg shadow-2xs font-semibold"
                        : "text-foreground-faint hover:text-foreground-subtle"
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Plan</span>
                  </button>
                </Hint>
                <Hint label={t("chat.input.buildHint")}>
                  <button
                    type="button"
                    aria-label={t("chat.input.buildAria")}
                    aria-pressed={!isPlan}
                    onClick={() => handleToggleMode(isPlan ? "build" : "plan")}
                    className={`flex items-center h-full gap-1 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer select-none ${
                      !isPlan
                        ? "bg-card text-foreground shadow-2xs font-semibold"
                        : "text-foreground-faint hover:text-foreground-subtle"
                    }`}
                  >
                    <Hammer className="w-3.5 h-3.5" />
                    <span>Build</span>
                  </button>
                </Hint>
              </div>

              {modelSwitcherNode}
              {reasoningEffortNode}
              {sourcePickerNode}
              {contextUsageNode}
            </div>
            <div className="shrink-0 flex items-center">
              {isLoading ? (
                <button
                  type="button"
                  onClick={onStop}
                  aria-label={t("chat.input.stopAria")}
                  className="h-8 px-3.5 bg-danger-solid hover:bg-danger-solid-hover text-danger-on-solid rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer select-none"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>{t("chat.input.stop")}</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={attachmentsUploading || (!input.trim() && attachments.length === 0)}
                  className="h-8 px-3.5 bg-brand-solid hover:bg-brand-solid-hover text-brand-on-solid rounded-lg text-xs font-medium transition-[background-color,box-shadow] duration-base hover:shadow-glow-brand disabled:opacity-40 disabled:cursor-not-allowed disabled:shadow-none flex items-center gap-1.5 shadow-xs cursor-pointer select-none"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{attachmentsUploading ? t("chat.input.uploading") : t("chat.input.send")}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
