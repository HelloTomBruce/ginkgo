/**
 * @ginkgolab/diagram - 54 种视觉类型、9 种语义模式及参考文档白名单目录
 */

import type { DiagramCategory, DiagramTypeEntry, SemanticPatternEntry } from "./types";

export const DIAGRAM_TYPES: readonly DiagramTypeEntry[] = [
  { id: "architecture", name: "Architecture", labelZh: "系统架构图", category: "architecture", whenToUse: "Components + connections in one snapshot; nested admin vs traffic scopes", referenceFile: "type-architecture.md" },
  { id: "architecture-delta", name: "Architecture delta", labelZh: "架构演进对比图", category: "architecture", whenToUse: "Structural change between synchronized Before / After topologies, with a Changes ledger", referenceFile: "type-architecture-delta.md" },
  { id: "it-state", name: "IT current-state", labelZh: "IT 现状全景图", category: "architecture", whenToUse: "Legacy IT landscape by phase or department; shows the before state", referenceFile: "type-it-state.md" },
  { id: "flowchart", name: "Flowchart", labelZh: "流程图", category: "flow", whenToUse: "Decision logic with branches", referenceFile: "type-flowchart.md" },
  { id: "sequence", name: "Sequence", labelZh: "时序图", category: "flow", whenToUse: "Time-ordered messages between actors", referenceFile: "type-sequence.md" },
  { id: "state", name: "State machine", labelZh: "状态机图", category: "flow", whenToUse: "States + transitions + guards", referenceFile: "type-state.md" },
  { id: "er", name: "ER / data model", labelZh: "ER 概念数据模型", category: "data", whenToUse: "Entities + fields + relationships", referenceFile: "type-er.md" },
  { id: "steps", name: "Steps", labelZh: "分步方法图", category: "flow", whenToUse: "A short ordered method with numbered stages, icons, and brief explanations", referenceFile: "type-steps.md" },
  { id: "timeline", name: "Timeline", labelZh: "时间线", category: "planning", whenToUse: "Events positioned in time", referenceFile: "type-timeline.md" },
  { id: "git-graph", name: "Git graph", labelZh: "Git 分支图", category: "flow", whenToUse: "Branching models, release and hotfix flows, backports, rebase vs merge", referenceFile: "type-git-graph.md" },
  { id: "swimlane", name: "Swimlane", labelZh: "泳道图", category: "flow", whenToUse: "Cross-functional process with handoffs", referenceFile: "type-swimlane.md" },
  { id: "quadrant", name: "Quadrant", labelZh: "四象限图", category: "planning", whenToUse: "Two-axis positioning / prioritization", referenceFile: "type-quadrant.md" },
  { id: "radar", name: "Radar / Spider", labelZh: "雷达图", category: "chart", whenToUse: "Multiple entities scored across 3–5 quantitative criteria", referenceFile: "type-radar.md" },
  { id: "polar", name: "Polar chart", labelZh: "极坐标/玫瑰图", category: "chart", whenToUse: "One quantitative series across cyclic categories; angle=category, radius=magnitude", referenceFile: "type-polar.md" },
  { id: "loop", name: "Loop", labelZh: "增强飞轮/闭环图", category: "flow", whenToUse: "Reinforcing cycle; the last step feeds the first and a hub accumulates state", referenceFile: "type-loop.md" },
  { id: "nested", name: "Nested", labelZh: "嵌套包含图", category: "architecture", whenToUse: "Hierarchy through containment / scope", referenceFile: "type-nested.md" },
  { id: "tree", name: "Tree", labelZh: "树状分解图", category: "architecture", whenToUse: "Parent → children relationships", referenceFile: "type-tree.md" },
  { id: "org-chart", name: "Org chart", labelZh: "组织/路由归属图", category: "planning", whenToUse: "Human/agent/team ownership, reporting, routing, escalation", referenceFile: "type-org-chart.md" },
  { id: "layers", name: "Layer stack", labelZh: "分层栈图", category: "architecture", whenToUse: "Stacked abstraction levels", referenceFile: "type-layers.md" },
  { id: "exploded", name: "Exploded axonometric", labelZh: "轴测爆炸拆解图", category: "architecture", whenToUse: "Parts of one object pulled apart along one axis: teardown, unboxing, assembly order", referenceFile: "type-exploded.md" },
  { id: "axonometric-plan", name: "Axonometric plan", labelZh: "轴测平面图", category: "architecture", whenToUse: "One floor or site seen from above at an angle", referenceFile: "type-axonometric-plan.md" },
  { id: "venn", name: "Venn", labelZh: "韦恩图", category: "chart", whenToUse: "Overlap between sets", referenceFile: "type-venn.md" },
  { id: "pyramid", name: "Pyramid / funnel", labelZh: "金字塔/漏斗图", category: "chart", whenToUse: "Ranked hierarchy or conversion drop-off", referenceFile: "type-pyramid.md" },
  { id: "bar", name: "Bar chart", labelZh: "柱状/哑铃对比图", category: "chart", whenToUse: "Quantitative comparison across categories", referenceFile: "type-bar.md" },
  { id: "waterfall", name: "Waterfall", labelZh: "瀑布桥接图", category: "chart", whenToUse: "A start total bridged to an end total by signed contributions", referenceFile: "type-waterfall.md" },
  { id: "treemap", name: "Treemap", labelZh: "矩形树/Marimekko", category: "chart", whenToUse: "Part-of-whole where the relative sizes are the story", referenceFile: "type-treemap.md" },
  { id: "heatmap", name: "Heatmap", labelZh: "热力矩阵图", category: "chart", whenToUse: "Cross-tabulated data; fill encodes value per cell", referenceFile: "type-heatmap.md" },
  { id: "line", name: "Line chart", labelZh: "折线/坡度/山脊/流图", category: "chart", whenToUse: "Continuous trends over time, slopegraph, ridgeline, streamgraph, or bump chart", referenceFile: "type-line.md" },
  { id: "gantt", name: "Gantt", labelZh: "甘特图", category: "planning", whenToUse: "Tasks and phases on a timeline", referenceFile: "type-gantt.md" },
  { id: "scatter", name: "Scatter plot", labelZh: "散点/气泡/蜂群/箱线图", category: "chart", whenToUse: "Correlation or distribution of variables; bubble, beeswarm, and box plot variants", referenceFile: "type-scatter.md" },
  { id: "high-level", name: "High-Level", labelZh: "高阶数据栈集群图", category: "data", whenToUse: "End-to-end data stack on a container cluster", referenceFile: "type-high-level.md" },
  { id: "process", name: "Process", labelZh: "多角色流程交接图", category: "flow", whenToUse: "Multi-actor sequential process with data handoffs", referenceFile: "type-process.md" },
  { id: "medallion", name: "Medallion", labelZh: "湖仓分层架构图", category: "data", whenToUse: "Multi-tier data storage with quality levels and access policies", referenceFile: "type-medallion.md" },
  { id: "data-flow", name: "Data flow", labelZh: "数据流管道图", category: "data", whenToUse: "Role-scoped data flow: who does what at each pipeline step", referenceFile: "type-data-flow.md" },
  { id: "dp-integration", name: "DP integration", labelZh: "数据平台集成拓扑", category: "data", whenToUse: "Integration topology of a data platform — sources → core → consumers", referenceFile: "type-dp-integration.md" },
  { id: "dp-security-matrix", name: "DP security matrix", labelZh: "数据权限矩阵图", category: "data", whenToUse: "Per-role / per-component access permissions matrix", referenceFile: "type-dp-security-matrix.md" },
  { id: "sankey", name: "Sankey", labelZh: "桑基流向图", category: "chart", whenToUse: "A quantity splitting and merging across stages, band width = amount", referenceFile: "type-sankey.md" },
  { id: "fishbone", name: "Fishbone", labelZh: "鱼骨根因图", category: "planning", whenToUse: "Causes of one observed effect, grouped by category (root-cause analysis)", referenceFile: "type-fishbone.md" },
  { id: "wardley", name: "Wardley map", labelZh: "沃德利演进图", category: "planning", whenToUse: "Value chain against evolution — what to build, buy, and what is moving", referenceFile: "type-wardley.md" },
  { id: "kanban", name: "Kanban", labelZh: "看板状态流", category: "planning", whenToUse: "Work-in-progress by state, with WIP limits and blocked items", referenceFile: "type-kanban.md" },
  { id: "journey", name: "User journey", labelZh: "用户旅程图", category: "planning", whenToUse: "What a person does across stages of an experience, and how it feels", referenceFile: "type-journey.md" },
  { id: "service-blueprint", name: "Service blueprint", labelZh: "服务蓝图", category: "planning", whenToUse: "What the customer does vs what the service hides, with a line of visibility", referenceFile: "type-service-blueprint.md" },
  { id: "deployment", name: "Deployment", labelZh: "部署拓扑图", category: "architecture", whenToUse: "Where software runs — zones, hosts, artifacts, replicas, ports", referenceFile: "type-deployment.md" },
  { id: "dependency", name: "Dependency graph", labelZh: "依赖关系/弧线图", category: "architecture", whenToUse: "What depends on what, with fan-in and cycles; arc diagram variant", referenceFile: "type-dependency.md" },
  { id: "uml-class", name: "UML class", labelZh: "UML 类图", category: "architecture", whenToUse: "Classes with operations, inheritance, composition", referenceFile: "type-uml-class.md" },
  { id: "story-map", name: "Story map", labelZh: "用户故事地图", category: "planning", whenToUse: "Narrative backbone sliced into releases, with the cut line", referenceFile: "type-story-map.md" },
  { id: "db-schema", name: "Database schema", labelZh: "物理库表 Schema", category: "data", whenToUse: "Physical tables: SQL types, constraints, indexes, column-level FKs", referenceFile: "type-db-schema.md" },
  { id: "sbgn", name: "SBGN", labelZh: "生物过程二分图", category: "data", whenToUse: "A biological process as a bipartite species/process graph", referenceFile: "type-sbgn.md" },
  { id: "requirement-traceability", name: "Requirement traceability", labelZh: "需求追踪矩阵图", category: "planning", whenToUse: "Source requirements, design elements, and tests linked by stable IDs", referenceFile: "type-requirement-traceability.md" },
  { id: "event-modeling", name: "Event modeling", labelZh: "事件建模时间轴", category: "flow", whenToUse: "Commands, resulting events, and read models across ordered stages", referenceFile: "type-event-modeling.md" },
  { id: "unit-grid", name: "Unit Grid", labelZh: "百格占比图", category: "chart", whenToUse: "One bounded whole counted in equal discrete units out of 100", referenceFile: "type-unit-grid.md" },
  { id: "schedule-network", name: "Schedule network", labelZh: "关键路径计划网络图", category: "planning", whenToUse: "Task precedence, critical paths and total float from durations", referenceFile: "type-schedule-network.md" },
  { id: "packet-structure", name: "Packet structure", labelZh: "协议报文位宽结构图", category: "data", whenToUse: "Fixed-width packet fields positioned and sized by bit offsets and lengths", referenceFile: "type-packet-structure.md" },
  { id: "procedure-chart", name: "Procedure chart", labelZh: "事务文书流程表", category: "flow", whenToUse: "People and paperwork through an administrative procedure: handoffs, delays, inspections", referenceFile: "type-procedure-chart.md" },
];

export const SEMANTIC_PATTERNS: readonly SemanticPatternEntry[] = [
  { id: "fan-in-queue", name: "Fan-in queue / bottleneck", trigger: "Fan-in, queue depth, finite capacity, bottleneck", nearestType: "data-flow", referenceFile: "semantic-patterns.md" },
  { id: "stage-slots", name: "Stage framework with semantic slots", trigger: "Repeated Question / Input / Governance / Output slots across stages", nearestType: "process", referenceFile: "semantic-patterns.md" },
  { id: "unstructured-to-artifact", name: "Unstructured input → structured artifact", trigger: "Conversation or loose input becomes a structured durable artifact", nearestType: "data-flow", referenceFile: "semantic-patterns.md" },
  { id: "paired-policy-traces", name: "Paired policy-evaluation traces", trigger: "Two rule traces need pass/fail/skipped/not-reached and first divergence", nearestType: "flowchart", referenceFile: "semantic-patterns.md" },
  { id: "secure-paved-road", name: "Secure paved road", trigger: "Trust boundaries plus permitted/forbidden ingress or deploy paths", nearestType: "architecture", referenceFile: "semantic-patterns.md" },
  { id: "governance-control-catalog", name: "Governance / control catalog", trigger: "Controls grouped by where they are enforced", nearestType: "layers", referenceFile: "semantic-patterns.md" },
  { id: "compensating-security-layers", name: "Compensating security layers", trigger: "Defenses compensate for prior gaps and residual risk propagates", nearestType: "layers", referenceFile: "semantic-patterns.md" },
  { id: "traceable-block-decomposition", name: "Traceable block decomposition", trigger: "Hierarchical, ID-addressable decomposition needing per-block I/O, constraints, and code link", nearestType: "tree", referenceFile: "semantic-patterns.md" },
  { id: "lifecycle-phase-map", name: "Lifecycle phase map", trigger: "One subject progresses through phases, waits, retries, cancellation, and terminal outcomes", nearestType: "state", referenceFile: "semantic-patterns.md" },
];

/** 辅助核心规范白名单映射（除 54 种 type-* 之外） */
export const CORE_REFERENCE_FILES: Record<string, string> = {
  "skill": "SKILL.md",
  "style-guide": "style-guide.md",
  "primitives-core": "primitives-core.md",
  "layout-budget": "layout-budget.md",
  "semantic-patterns": "semantic-patterns.md",
  "output-spec": "output-spec.md",
  "animation": "animation.md",
  "onboarding": "onboarding.md",
  "profiles": "profiles.md",
  "export": "export.md",
  "import-mermaid": "import-mermaid.md",
  "import-drawio": "import-drawio.md",
  "import-excalidraw": "import-excalidraw.md",
  "import-plantuml": "import-plantuml.md",
  "primitive-annotation": "primitive-annotation.md",
  "primitive-icons": "primitive-icons.md",
  "primitive-sketchy": "primitive-sketchy.md",
  "primitive-terminal": "primitive-terminal.md",
};

export function searchDiagramCatalog(options: {
  category?: DiagramCategory | "all";
  query?: string;
}) {
  const category = options.category ?? "all";
  const q = options.query?.trim().toLowerCase();

  const types =
    category === "pattern"
      ? []
      : DIAGRAM_TYPES.filter((t) => {
          if (category !== "all" && t.category !== category) return false;
          if (!q) return true;
          return (
            t.id.includes(q) ||
            t.name.toLowerCase().includes(q) ||
            t.labelZh.toLowerCase().includes(q) ||
            t.whenToUse.toLowerCase().includes(q)
          );
        });

  const patterns =
    category === "all" || category === "pattern"
      ? SEMANTIC_PATTERNS.filter((p) => {
          if (!q) return true;
          return (
            p.id.includes(q) ||
            p.name.toLowerCase().includes(q) ||
            p.trigger.toLowerCase().includes(q) ||
            p.nearestType.includes(q)
          );
        })
      : [];

  return { types, patterns };
}

/** 将 topic 解析为受白名单保护的 reference 文件名 */
export function resolveReferenceFilename(topic: string): string | null {
  const normalized = topic
    .trim()
    .toLowerCase()
    .replace(/\.md$/, "")
    .replace(/^references\//, "");

  if (CORE_REFERENCE_FILES[normalized]) {
    return CORE_REFERENCE_FILES[normalized];
  }

  const stripped = normalized.replace(/^type-/, "");
  const matched = DIAGRAM_TYPES.find(
    (t) => t.id === stripped || t.name.toLowerCase() === normalized
  );
  if (matched) return matched.referenceFile;

  return null;
}
