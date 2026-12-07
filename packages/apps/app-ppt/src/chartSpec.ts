/**
 * chartSpec：chart 布局的图表模型、逐类型校验与序列归一（从 pptSpec 抽出的自洽单元）。
 *
 * 同构模块（零依赖）：pptSpec（spec 整体校验）与 deckHtml / deckPptx（双端渲染）
 * 共同消费——模型、校验、序列归一住同一处，双端各自只做视图映射（图例名、
 * 归一化序列等跨端事实从这里取，避免预览与产物漂移）。
 */

/** 图表类型全枚举（语义对齐平台 chart-spec CHART_TYPES，字段按 deck 场景裁剪） */
export const CHART_LAYOUT_TYPES = [
  "bar",
  "stacked-bar",
  "line",
  "area",
  "combo",
  "pie",
  "donut",
  "scatter",
  "gauge",
  "heatmap",
  "table",
] as const;

export type SlideChartType = (typeof CHART_LAYOUT_TYPES)[number];

/** 多序列（bar/line/area 多系列、stacked-bar/combo 必填） */
export interface SlideChartSeries {
  name?: string;
  values: number[];
}

/** 图表页的确定性图表描述（编译器映射为 HTML/SVG 与 pptx 原生图表/着色表格） */
export interface SlideChartSpec {
  type: SlideChartType;
  /** 类目轴/扇区名（gauge/table/scatter 可省） */
  labels?: string[];
  /** 单序列（向后兼容旧 deck；与 labels 等长） */
  values?: number[];
  /** 多序列（bar/line/area 多系列；stacked-bar 需 ≥2；combo 恰好 2：首序列柱、次序列线） */
  series?: SlideChartSeries[];
  /** scatter：散点（≥2 项） */
  points?: Array<{ x: number; y: number; name?: string }>;
  /** gauge：当前值与区间（缺省 0..100） */
  value?: number;
  min?: number;
  max?: number;
  /** heatmap：行名 × 列名 的值矩阵 */
  rows?: string[];
  columns?: string[];
  matrix?: number[][];
  /** table：列名 + 行数据（行数 ≤12） */
  tableColumns?: string[];
  tableRows?: string[][];
  caption?: string;
}

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

const isNumberArray = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length > 0 && v.every((n) => isFiniteNumber(n));

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string");

/** heatmap / table 的行列预算（超出走校验错误给自修文案，不静默裁剪） */
export const CHART_TABLE_ROW_LIMIT = 12;
export const HEATMAP_COL_LIMIT = 12;

/** 多序列缺省名（HTML 图例与 PPTX 图例同源——预览与产物一致） */
const defaultSeriesName = (i: number): string => `系列 ${i + 1}`;

/** 图表序列归一：values 单序列或 series 多序列 → 统一序列表（双端渲染共用） */
export function chartSeriesOf(
  chart: SlideChartSpec
): Array<{ name: string; values: number[] }> {
  if (Array.isArray(chart.series) && chart.series.length > 0) {
    return chart.series.map((s, i) => ({
      name: s.name ?? defaultSeriesName(i),
      values: s.values,
    }));
  }
  return Array.isArray(chart.values) && chart.values.length > 0
    ? [
        {
          name: chart.type === "pie" || chart.type === "donut" ? "占比" : defaultSeriesName(0),
          values: chart.values,
        },
      ]
    : [];
}

/**
 * chart 布局的逐类型校验（错误文案精确到字段，供模型自修）。
 * 旧三型（bar/line/pie）的既有错误文案逐字保留——向后兼容锁（compileDeck 用例）。
 */
export function validateSlideChart(
  chart: SlideChartSpec,
  at: string,
  errors: string[]
): void {
  if (!CHART_LAYOUT_TYPES.includes(chart.type)) {
    errors.push(`${at}（chart）type 仅支持 ${CHART_LAYOUT_TYPES.join(" / ")}`);
    return;
  }
  const type = chart.type;
  const series = Array.isArray(chart.series) ? chart.series : [];
  const labelsOk = isStringArray(chart.labels);
  const singleValuesOk = isNumberArray(chart.values);

  // 类目轴族（bar/line/area/pie/donut）：单序列 values 或多序列 series 二选一
  if (type === "bar" || type === "line" || type === "area" || type === "pie" || type === "donut") {
    if (series.length > 0) {
      if (singleValuesOk) {
        errors.push(
          `${at}（chart ${type}）values 与 series 同时存在时以 series 为准，请移除冗余 values`
        );
        return;
      }
      if (!labelsOk) {
        errors.push(`${at}（chart ${type}）多序列需提供非空 labels`);
        return;
      }
      const mismatched = series.some(
        (s) => !s || !isNumberArray(s.values) || s.values.length !== chart.labels!.length
      );
      if (mismatched) {
        errors.push(`${at}（chart ${type}）series 各序列必须与 labels 等长且全为数值`);
        return;
      }
      if ((type === "pie" || type === "donut") && series.length > 1) {
        errors.push(`${at}（chart ${type}）饼/环仅支持单序列`);
      }
      return;
    }
    if (!singleValuesOk) {
      errors.push(`${at}（chart ${type}）缺 values 数值数组（或改用 series 多序列）`);
      return;
    }
    if (!labelsOk || chart.labels!.length !== chart.values!.length) {
      errors.push(`${at}（chart）labels 与 values 必须为等长非空数组且 values 全为数值`);
    }
    return;
  }

  switch (type) {
    case "stacked-bar": {
      if (!labelsOk) {
        errors.push(`${at}（chart stacked-bar）需提供非空 labels`);
        break;
      }
      if (series.length < 2) {
        errors.push(
          `${at}（chart stacked-bar）需至少两个 series（堆叠各组，每项 { name?, values }）`
        );
        break;
      }
      const mismatched = series.some(
        (s) => !s || !isNumberArray(s.values) || s.values.length !== chart.labels!.length
      );
      if (mismatched) {
        errors.push(`${at}（chart stacked-bar）series 各序列必须与 labels 等长且全为数值`);
        break;
      }
      // 负值堆叠 HTML 与 PPTX 渲染语义不一致（HTML 侧负段重叠）——校验层约束非负
      const hasNegative = series.some((s) => s.values.some((v) => v < 0));
      if (hasNegative) {
        errors.push(
          `${at}（chart stacked-bar）序列值需为非负数（暂不支持负值堆叠），负值数据请改用 bar 多序列或 combo`
        );
      }
      break;
    }
    case "combo": {
      if (!labelsOk) {
        errors.push(`${at}（chart combo）需提供非空 labels`);
        break;
      }
      if (series.length !== 2) {
        errors.push(
          `${at}（chart combo）需恰好两个 series：series[0] 为柱、series[1] 为线（各含 { name?, values }）`
        );
        break;
      }
      const mismatched = series.some(
        (s) => !s || !isNumberArray(s.values) || s.values.length !== chart.labels!.length
      );
      if (mismatched) {
        errors.push(`${at}（chart combo）series 各序列必须与 labels 等长且全为数值`);
      }
      break;
    }
    case "scatter": {
      if (
        !Array.isArray(chart.points) ||
        chart.points.length < 2 ||
        chart.points.some((pt) => !pt || !isFiniteNumber(pt.x) || !isFiniteNumber(pt.y))
      ) {
        errors.push(
          `${at}（chart scatter）需 points 数组（≥2 项，每项 { x, y, name? }，x/y 为有限数值）`
        );
      }
      break;
    }
    case "gauge": {
      const min = isFiniteNumber(chart.min) ? chart.min : 0;
      const max = isFiniteNumber(chart.max) ? chart.max : 100;
      if (!isFiniteNumber(chart.value)) {
        errors.push(`${at}（chart gauge）缺 value 数值`);
      } else if (min >= max) {
        errors.push(`${at}（chart gauge）max 必须大于 min`);
      } else if (chart.value < min || chart.value > max) {
        errors.push(`${at}（chart gauge）value 需在 [min, max] 区间内`);
      }
      break;
    }
    case "heatmap": {
      if (!isStringArray(chart.rows) || !isStringArray(chart.columns)) {
        errors.push(`${at}（chart heatmap）需非空 rows 与 columns 字符串数组`);
        break;
      }
      if (
        chart.rows.length > CHART_TABLE_ROW_LIMIT ||
        chart.columns.length > HEATMAP_COL_LIMIT
      ) {
        errors.push(
          `${at}（chart heatmap）行列数超出预算（行 ≤${CHART_TABLE_ROW_LIMIT}，列 ≤${HEATMAP_COL_LIMIT}），请精简`
        );
        break;
      }
      const matrix = chart.matrix;
      const shapeOk =
        Array.isArray(matrix) &&
        matrix.length === chart.rows.length &&
        matrix.every((row) => Array.isArray(row) && row.length === chart.columns!.length);
      if (!shapeOk) {
        errors.push(
          `${at}（chart heatmap）matrix 必须为 rows×columns 形状的二维数值数组`
        );
        break;
      }
      const allFinite = matrix!.every((row) => row.every((v) => isFiniteNumber(v)));
      if (!allFinite) {
        errors.push(`${at}（chart heatmap）matrix 全部元素必须为有限数值`);
      }
      break;
    }
    case "table": {
      if (!isStringArray(chart.tableColumns)) {
        errors.push(`${at}（chart table）需非空 tableColumns 字符串数组`);
        break;
      }
      if (chart.tableColumns.length > HEATMAP_COL_LIMIT) {
        errors.push(`${at}（chart table）列数超出预算（≤${HEATMAP_COL_LIMIT}），请精简`);
        break;
      }
      const rows = chart.tableRows;
      if (
        !Array.isArray(rows) ||
        rows.length === 0 ||
        rows.length > CHART_TABLE_ROW_LIMIT ||
        rows.some(
          (row) =>
            !Array.isArray(row) ||
            row.length !== chart.tableColumns!.length ||
            row.some((cell) => typeof cell !== "string")
        )
      ) {
        errors.push(
          `${at}（chart table）tableRows 每行须为与 tableColumns 等长的字符串数组（1-${CHART_TABLE_ROW_LIMIT} 行）`
        );
      }
      break;
    }
  }
}
