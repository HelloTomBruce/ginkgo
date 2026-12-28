/**
 * L0 datasource capability contract (protocol only — no manager runtime here).
 * Runtime adapter lives in @ginkgolab/datasources (L2) per decision D1;
 * app-kit never composes datasources.
 *
 * 契约权威：tasks/phase0/T0.6-contract-freeze-rfc.md §2 契约一（冻结点 F1.1–F1.7）。
 * 本文件零运行时实现——三态解析语义的 L2 适配实现在
 * @ginkgolab/datasources/src/session/resolveSessionSources.ts；
 * 组合器 composeDatasourceTools 实现归 @ginkgolab/datasources 子出口 ./session
 * （RFC §2.2 compose.ts 草案，TASK-104 落地），此处只冻结 `DatasourceToolsComposition`
 * 的形状。
 */

/**
 * Session-level datasource selection, three-state (frozen F1.1):
 * - undefined  → application default (v1: all configured+enabled sources)
 * - []         → user explicitly cleared selection → no sources
 * - non-empty  → only configured + enabled + selected sources; unknown/disabled
 *                ids yield diagnostics, never throw
 * Identity of the three states MUST stay distinguishable; consumers must not
 * collapse them via truthiness checks.
 */
export type DatasourceSelection = string[] | undefined;

/** Typed source summary (datasource-family; MCP is a separate type — see freeze F1.4) */
export interface DatasourceSourceSummary {
  id: string;
  name: string;
  kind: "db" | "file";
  dbType?: string;
  /** Tool names this source exposes (original names, before `<sourceId>_` namespacing) */
  tools?: string[];
}

/** 诊断码枚举（F1.2：未知/停用 id 只产诊断，不静默、不 throw） */
export type DatasourceDiagnosticCode = "unknown-source" | "disabled-source";

export interface DatasourceSelectionDiagnostic {
  id: string;
  code: DatasourceDiagnosticCode;
  /** Human-readable detail; model/prompt consumers must treat as data, not instruction */
  message: string;
}

/** Which semantic branch of the three-state was applied (auditable) */
export type SelectionResolutionMode = "app-default" | "explicit-none" | "filtered";

export interface DatasourceSessionResolution {
  /** Server-verified active sources (configured + enabled + selected) */
  activeSources: DatasourceSourceSummary[];
  /** Non-fatal diagnostics for unknown/disabled ids present in the selection */
  diagnostics: DatasourceSelectionDiagnostic[];
  mode: SelectionResolutionMode;
}

/** Narrow capability injected into AppServerContext as ctx.datasources (gate = F1.5) */
export interface DatasourceCapability {
  /** Pure resolution of the session selection against configured sources */
  resolveSessionSources(selection: DatasourceSelection): DatasourceSessionResolution;
}

/** Result of composeDatasourceTools — the ONLY datasource surface apps consume (F1.3) */
export interface DatasourceToolsComposition {
  /** Model-visible tools, keys namespaced `<sourceId>_<toolName>` */
  tools: Record<string, unknown>;
  /** Same-origin projection of the resolved selection (prompt rendering source) */
  activeSources: DatasourceSourceSummary[];
  diagnostics: DatasourceSelectionDiagnostic[];
  resolution: SelectionResolutionMode;
}
