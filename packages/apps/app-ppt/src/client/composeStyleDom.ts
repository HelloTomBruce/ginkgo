import { COMPOSE_CSS, COMPOSE_PREVIEW_STYLE_CSS } from "../compose/renderHtml";

let styleInjected = false;

/** COMPOSE_CSS 一次性注入文档头（对话预览组件与风格预览面板共用，杜绝两份样式注入） */
export function ensureComposeStyle(): void {
  if (styleInjected || typeof document === "undefined") return;
  const el = document.createElement("style");
  el.setAttribute("data-ppt-compose", "");
  el.textContent = `${COMPOSE_CSS}\n${COMPOSE_PREVIEW_STYLE_CSS}`;
  document.head.appendChild(el);
  styleInjected = true;
}
