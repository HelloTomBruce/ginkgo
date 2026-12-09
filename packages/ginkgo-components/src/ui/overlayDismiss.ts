"use client";

/**
 * 自绘弹层原语的「Radix overlay 安全」Escape 处理（组合契约的机制载体）。
 *
 * 背景：Radix DismissableLayer（Dialog/Popover/DropdownMenu 等的关闭机制）
 * 在 document **捕获层**监听 Escape，判定 `!event.defaultPrevented` 即
 * dismiss 整个 overlay。若自绘原语（Select 等）把 Escape 监听挂在 document
 * **冒泡层**，捕获层先于一切冒泡/React 根处理器执行——补 preventDefault 或
 * 在冒泡层 stopPropagation 都来不及，会出现「关下拉的同时连坐关闭外层
 * Dialog」。
 *
 * 解法：把监听挂到 **window 捕获层**——它是事件传播路径的第一站，早于一切
 * document 级监听；在此 stopPropagation 即可独占本次 Escape（外层
 * DismissableLayer 完全感知不到），实现「只关自己，不伤宿主 overlay」。
 *
 * 约束：所有自绘弹层类原语（面板会响应 Escape 关闭的）必须经本助手挂
 * Escape 监听，禁止直接在 document 冒泡层挂载——见 README 双形态分工表。
 */
export function attachOverlayEsc(onClose: () => void): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    onClose();
  };
  window.addEventListener("keydown", onKey, { capture: true });
  return () => window.removeEventListener("keydown", onKey, { capture: true });
}
