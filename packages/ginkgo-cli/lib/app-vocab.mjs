/**
 * 应用词汇表（CLI 侧共享——create 校验与 validate 预检的单一来源）。
 *
 * 与宿主词汇同源：
 * - APP_ID_RE 对齐 src/lib/apps/devAppLoader.ts / seedInstaller.ts；
 * - SCOPED_PACKAGE_RE 对齐 src/lib/apps/appSpec.ts 的 SCOPED_NPM_SPEC 包名段；
 * - JS_ENTRY_RE 对齐 devAppLoader 的构建产物判定。
 */

/** 应用 id 词汇 */
export const APP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** scoped npm 包名（@scope/name） */
export const SCOPED_PACKAGE_RE = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
/** 构建后 JS 产物（.js/.mjs） */
export const JS_ENTRY_RE = /\.(?:m?js)$/i;
