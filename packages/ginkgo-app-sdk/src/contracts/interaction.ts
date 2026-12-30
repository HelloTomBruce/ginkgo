/**
 * @ginkgolab/app-sdk · 交互卡域（InteractionSpec，docs/interaction-spec-plan.md）
 *
 * 通用人机协同交互原语：LLM 声明受控交互结构（InteractionRequest）→ 平台渲染
 * 表单卡 → 用户结构化回填（InteractionReply）→ 载荷按 id 配对回流下一 run。
 * human_input 与审批卡分别是其消费者特例 / 渲染件复用方。
 *
 * 控件 type 枚举**封闭**：模型发明类型即 schema 校验失败（工具错误自查重试）。
 * 规模上限：controls ≤ 6、options ≤ 6、单值 ≤ 2KB（防 prompt 膨胀与巨表单）。
 */

/** 单个交互控件（type 枚举封闭，平台只渲染白名单形态） */
export type InteractionControl =
  | {
      type: "choice";
      name: string;
      label: string;
      /** 选项文本列表（≤6 项，工具 schema 同步约束） */
      options: string[];
      /** 多选（缺省单选） */
      multiple?: boolean;
    }
  | {
      /** 下拉单选：选项较多（chip 平铺会挤爆卡片）时用，options 可到 20 */
      type: "select";
      name: string;
      label: string;
      options: string[];
      placeholder?: string;
    }
  | {
      type: "text" | "textarea";
      name: string;
      label: string;
      placeholder?: string;
      /** 缺省必填 */
      required?: boolean;
    }
  | {
      /** 日期选择（原生 date input，宿主日历语义） */
      type: "date";
      name: string;
      label: string;
      /** ISO 日期下限（含） */
      min?: string;
      /** ISO 日期上限（含） */
      max?: string;
      required?: boolean;
    }
  | {
      /** 数字输入（原生 number input，步进与边界由宿主原生语义承载） */
      type: "number";
      name: string;
      label: string;
      placeholder?: string;
      min?: number;
      max?: number;
      /** 步进（缺省 1） */
      step?: number;
      required?: boolean;
    }
  | {
      type: "password";
      name: string;
      label: string;
    }
  | {
      type: "confirm";
      /** 确认按钮文案（缺省走 i18n） */
      acceptLabel?: string;
      /** 拒绝按钮文案（缺省走 i18n） */
      rejectLabel?: string;
    };

/** LLM 发起的交互请求（request_human_input 工具入参的持久化形态） */
export interface InteractionRequest {
  /** 一句话问题/事项（卡片标题） */
  title: string;
  /** markdown 补充说明 */
  detail?: string;
  /** collect 收集信息 / confirm 二次确认 */
  kind: "collect" | "confirm";
  /** 控件列表（1~6 个） */
  controls: InteractionControl[];
}

/** 用户经交互卡提交的结构化答复（TurnBody.interactionReply 载荷） */
export interface InteractionReply {
  /** 配对的请求 id */
  id: string;
  /** submit 提交 / cancel 拒绝（confirm 控件的拒绝语义也走 cancel） */
  action: "submit" | "cancel";
  /** 按 control.name 收集的值（password 字段在回执段以 [REDACTED] 占位） */
  values: Record<string, string>;
  /** 可选补充说明 */
  note?: string;
}

/** 会话挂起态槽位（llm 写 / turnAssembly 消费；时间线渲染数据走注解不经此键） */
export interface PendingInteraction {
  id: string;
  title: string;
  kind: InteractionRequest["kind"];
  controls: InteractionControl[];
  askedAt: string;
}
