// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { POST, GET, collectRunningIds } from "./route";
import { bootstrapApps } from "@/lib/apps/bootstrap";

/** 薄壳冒烟：接线正确性（包 handler + 应用数据源单例）经真实路由导出验证 */
describe("POST /api/analyze 薄壳", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ["OPENAI_API_KEY", "LLM_API_KEY"]) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("无 key 请求返回合规降级流（引导「设置」）", { timeout: 20000 }, async () => {
    // 生产语义镜像：bootstrap（应用注册）先于首个请求；降级文案经活跃应用
    // server 契约声明化供给（默认 general 未声明 → 中立缺省）
    await bootstrapApps();
    const res = await POST(
      new Request("http://localhost:3006/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [] }),
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    const text = await res.text();
    // 默认应用 general 不声明 noApiKeyMessage（领域文案归 analytics 声明）→
    // 编排层中立缺省——per-request 活跃应用解析的正确语义（B1 契约化）
    expect(text).toContain("请先在右上角「设置」中配置您的 API Key");
  });

  it("GET /api/analyze 探针：无 sessionId 或无任务返回 running/hasTask 均为 false", async () => {
    const res = await GET(new Request("http://localhost:3006/api/analyze?sessionId=sess_none"));
    expect(res.status).toBe(200);
    const data = await res.json();
    // hasTask 覆盖「客户端脱钩期间任务已后台完成」的 30s 保留窗，供重放收尾
    expect(data).toEqual({ running: false, hasTask: false });
  });

  it("GET /api/analyze 支持 sessionIds 批量运行态查询", async () => {
    const res = await GET(
      new Request("http://localhost:3006/api/analyze?sessionIds=sess_1,sess_2")
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toEqual({ runningIds: [] });
  });

  it("collectRunningIds 批量过滤正路径：只保留运行中的会话且保持入参顺序", async () => {
    const runningIds = await collectRunningIds(
      ["sess_a", "sess_b", "sess_c", "sess_d"],
      async (id) => id !== "sess_b" && id !== "sess_d"
    );
    expect(runningIds).toEqual(["sess_a", "sess_c"]);
    // 空入参安全
    expect(await collectRunningIds([], async () => true)).toEqual([]);
  });

  it("POST /api/analyze 支持 action: stop 显式中止任务", async () => {
    const res = await POST(
      new Request("http://localhost:3006/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", sessionId: "sess_stop" }),
      })
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toEqual({ ok: true, stopped: true });
  });
});
