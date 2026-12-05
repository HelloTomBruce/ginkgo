/**
 * @ginkgolab/llm - 聊天附件内联器（协议层，领域中立）
 *
 * UIMessage.experimental_attachments 携带的是宿主内部的引用 URL
 * （/api/workspace?...&filePath=attachments/...）——供应商 API 解析不了相对
 * URL，必须在编排层换成 dataUri 内联进消息。附件二进制由宿主经
 * `resolveWorkspaceAttachment` 接缝供文（存储根与路径安全归宿主薄壳），
 * 本模块只做协议形态转换与门禁，零 fs 依赖。
 *
 * 门禁（视觉能力双保险的服务侧兜底）：
 *   - 模型未声明视觉能力 → 剥图 + 尾注注记（防供应商 API 报错难懂）；
 *   - 未注入供文接缝（应用无工作区）→ 剥图 + 区分文案；
 *   - 单条消息超过 maxPerMessage 张 / 单张超过 maxBytesPerFile → 超限部分剥图并注记。
 *
 * 外部 URL（http/https）原样透传：部分供应商支持在线图片引用，宿主上传链路
 * 不会产生这类引用，此处不越权改写。
 */

export interface WorkspaceAttachmentBlob {
  /** 完整 dataUri（含 data:<mime>;base64, 前缀） */
  dataUri: string;
  bytes: number;
}

export interface InlineAttachmentsOptions {
  /** 供文接缝：按应用 + 会话 + 沙箱相对路径取附件；null 表示文件缺失/不可读/类型不允许 */
  resolveWorkspaceAttachment?: (ref: {
    appId: string;
    sessionId: string;
    filePath: string;
  }) => Promise<WorkspaceAttachmentBlob | null>;
  /** 视觉能力生效判定（调用方已合并显式声明与名称推断） */
  supportsVision: boolean;
  /** 供文所需的会话 id（服务端从请求体归一后传入） */
  sessionId: string;
  /** 供文所需的应用 id（沙箱按 appId/sessionId 归位） */
  appId: string;
  /** 单条消息附件数量上限（缺省 4） */
  maxPerMessage?: number;
  /** 单个附件体积上限（缺省 10MB） */
  maxBytesPerFile?: number;
}

interface ChatAttachment {
  name?: string;
  contentType?: string;
  url: string;
}

interface UserMessageLike {
  role?: unknown;
  content?: unknown;
  experimental_attachments?: unknown;
}

/** 内部附件引用 URL 前缀（宿主 /api/workspace 只读投影） */
const WORKSPACE_REF_PREFIX = "/api/workspace?";

const DEFAULT_MAX_PER_MESSAGE = 4;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

/** 从内部附件引用 URL 中提取 filePath 参数；非内部引用返回 null（外部 URL 原样透传） */
export function extractWorkspaceFilePath(url: string): string | null {
  if (typeof url !== "string" || !url.startsWith(WORKSPACE_REF_PREFIX)) return null;
  try {
    const filePath = new URL(url, "http://localhost").searchParams.get("filePath");
    return filePath && filePath.trim() ? filePath : null;
  } catch {
    return null;
  }
}

function asAttachments(value: unknown): ChatAttachment[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const list: ChatAttachment[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const candidate = item as ChatAttachment;
    if (typeof candidate.url !== "string" || !candidate.url) continue;
    list.push({ name: candidate.name, contentType: candidate.contentType, url: candidate.url });
  }
  return list.length > 0 ? list : null;
}

function appendNote(content: unknown, note: string): string | unknown {
  if (typeof content !== "string" || content.length === 0) return note;
  return `${content}\n\n${note}`;
}

/**
 * 就地转换 user 消息的 experimental_attachments：
 * 内部引用 → dataUri；不可内联的按门禁剥图并在消息尾部附注记。
 * 仅在发生实际变更时克隆消息（clone-on-write），未变更的引用原样保留。
 */
export async function inlineChatAttachments(
  messages: unknown[],
  options: InlineAttachmentsOptions
): Promise<unknown[]> {
  if (!Array.isArray(messages)) return messages;
  const maxPerMessage = options.maxPerMessage ?? DEFAULT_MAX_PER_MESSAGE;
  const maxBytesPerFile = options.maxBytesPerFile ?? DEFAULT_MAX_BYTES;
  const out: unknown[] = [...messages];
  let changed = false;

  for (let index = 0; index < out.length; index += 1) {
    const message = out[index] as UserMessageLike | null;
    if (typeof message !== "object" || message === null || message.role !== "user") continue;
    const attachments = asAttachments(message.experimental_attachments);
    if (attachments === null) continue;

    // 门禁 1：非视觉模型或无供文接缝 → 全量剥图 + 注记（照发文本，防供应商报错难懂）
    if (!options.supportsVision || !options.resolveWorkspaceAttachment) {
      const note = options.supportsVision
        ? `[用户随消息发送了 ${attachments.length} 张图片，但当前会话未启用工作区，无法读取图片内容]`
        : `[用户随消息发送了 ${attachments.length} 张图片，当前模型不支持视觉输入，图片已被忽略]`;
      out[index] = {
        ...message,
        content: appendNote(message.content, note),
        experimental_attachments: [],
      };
      changed = true;
      continue;
    }

    // 门禁 2：逐张内联，超限/读取失败的部分剥图并注记
    const kept: ChatAttachment[] = [];
    let dropped = 0;
    for (const attachment of attachments) {
      if (kept.length >= maxPerMessage) {
        // 数量上限：剩余附件不再读盘，直接计为丢弃
        dropped += 1;
        continue;
      }
      const filePath = extractWorkspaceFilePath(attachment.url);
      if (filePath === null) {
        // 外部 URL（http/https）原样透传
        kept.push(attachment);
        continue;
      }
      let blob: WorkspaceAttachmentBlob | null = null;
      try {
        blob = await options.resolveWorkspaceAttachment({
          appId: options.appId,
          sessionId: options.sessionId,
          filePath,
        });
      } catch {
        blob = null;
      }
      if (blob === null || blob.bytes > maxBytesPerFile) {
        dropped += 1;
        continue;
      }
      kept.push({
        ...attachment,
        url: blob.dataUri,
        // 以 dataUri 实际 MIME 为准（宿主侧 magic-byte 校验后的真值）
        contentType: blob.dataUri.slice(5, blob.dataUri.indexOf(";")) || attachment.contentType,
      });
    }

    // 纯图片消息（无文字）：text 部件不能是空串（部分供应商拒绝），补中立占位
    const baseContent =
      typeof message.content === "string" && message.content.trim() === "" && kept.length > 0
        ? "[图片]"
        : message.content;
    const contentChanged = baseContent !== message.content;

    if (dropped > 0) {
      const note = `[有 ${dropped} 张图片超出数量/大小限制或读取失败，已被忽略]`;
      out[index] = {
        ...message,
        content: appendNote(baseContent, note),
        experimental_attachments: kept,
      };
      changed = true;
    } else if (contentChanged) {
      out[index] = { ...message, content: baseContent, experimental_attachments: kept };
      changed = true;
    } else {
      // 逐张比对：任一 url 变为 dataUri 即视为变更
      const inlined = attachments.some((attachment, position) => kept[position].url !== attachment.url);
      if (inlined) {
        out[index] = { ...message, experimental_attachments: kept };
        changed = true;
      }
    }
  }

  return changed ? out : messages;
}
