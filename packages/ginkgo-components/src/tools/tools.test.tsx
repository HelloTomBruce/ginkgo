import { describe, it, expect } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { DiffViewer, computeLineDiff, parseUnifiedDiff } from "./DiffViewer";
import { ApprovalCard } from "./ApprovalCard";
import { ModeApprovalCard } from "./ModeApprovalCard";
import { TerminalViewer } from "./TerminalViewer";
import { JsonViewer } from "./JsonViewer";

describe("DiffViewer 差异计算与渲染", () => {
  it("computeLineDiff 能够正确识别新增、删除和不变行", () => {
    const orig = "const a = 1;\nconst b = 2;";
    const mod = "const a = 1;\nconst b = 3;\nconst c = 4;";
    const diff = computeLineDiff(orig, mod);

    expect(diff).toEqual([
      { type: "normal", text: "const a = 1;", oldLineNumber: 1, newLineNumber: 1 },
      { type: "delete", text: "const b = 2;", oldLineNumber: 2 },
      { type: "add", text: "const b = 3;", newLineNumber: 2 },
      { type: "add", text: "const c = 4;", newLineNumber: 3 },
    ]);
  });

  it("parseUnifiedDiff 能够解析标准 unified diff 文本", () => {
    const patch = `--- a/file.ts\n+++ b/file.ts\n@@ -1,2 +1,2 @@\n-hello\n+world`;
    const diff = parseUnifiedDiff(patch);
    expect(diff).toHaveLength(2);
    expect(diff[0].type).toBe("delete");
    expect(diff[0].text).toBe("hello");
    expect(diff[1].type).toBe("add");
    expect(diff[1].text).toBe("world");
  });

  it("渲染 DiffViewer 并支持展开与切换模式", () => {
    render(<DiffViewer original="foo" modified="bar" title="测试修改" />);
    expect(screen.getByText("测试修改")).toBeDefined();
    expect(screen.getByText("+1")).toBeDefined();
    expect(screen.getByText("-1")).toBeDefined();
  });
});

describe("ApprovalCard 人机协同审批卡", () => {
  it("待审批状态渲染批准和拒绝按钮，点击批准触发回调", () => {
    let approved = false;
    render(
      <ApprovalCard
        title="高危执行确认"
        riskLevel="danger"
        status="pending"
        onApprove={() => {
          approved = true;
        }}
      />
    );
    expect(screen.getByText("高危审批")).toBeDefined();
    const btn = screen.getByText("批准执行");
    fireEvent.click(btn);
    expect(approved).toBe(true);
  });

  it("支持输入拒绝原因并回传", () => {
    let rejectReason: string | undefined;
    render(
      <ApprovalCard
        title="删除文件"
        status="pending"
        onReject={(reason) => {
          rejectReason = reason;
        }}
      />
    );
    const rejectBtn = screen.getByText("拒绝");
    fireEvent.click(rejectBtn);

    const textarea = screen.getByPlaceholderText("告诉大模型为什么拒绝，或提出具体的修改建议...");
    fireEvent.change(textarea, { target: { value: "禁止删除核心文件" } });

    const confirmReject = screen.getByText("确认拒绝并回传");
    fireEvent.click(confirmReject);
    expect(rejectReason).toBe("禁止删除核心文件");
  });

  it("已批准状态显示已批准徽标", () => {
    render(<ApprovalCard title="已批准的任务" status="approved" />);
    expect(screen.getByText("已批准")).toBeDefined();
  });
});

describe("TerminalViewer 终端命令行卡", () => {
  it("渲染命令行与输出内容", () => {
    render(
      <TerminalViewer
        command="npm run build"
        output="Compiled successfully"
        exitCode={0}
        defaultOpen={true}
      />
    );
    expect(screen.getByText("npm run build")).toBeDefined();
    expect(screen.getByText("Compiled successfully")).toBeDefined();
    expect(screen.getByText("成功")).toBeDefined();
  });
});

describe("ModeApprovalCard 模式提权审批卡", () => {
  const samplePayload = {
    targetMode: "build" as const,
    summary: "设计方案已规划就绪，申请切换至构建模式创建画板",
    changes: [
      {
        type: "file_create" as const,
        target: "project/canvas.json",
        description: "画板配置文件",
      },
      {
        type: "command" as const,
        target: "claude-design serve",
        description: "启动预览服务",
      },
    ],
    riskLevel: "medium" as const,
  };

  it("渲染待审批状态、摘要、拟变更列表，点击批准触发回调", () => {
    let approvedPayload: unknown = null;
    render(
      <ModeApprovalCard
        payload={samplePayload}
        onApprove={(p) => {
          approvedPayload = p;
        }}
      />
    );

    expect(screen.getByText("申请切换至构建模式 (Build)")).toBeDefined();
    expect(screen.getByText(samplePayload.summary)).toBeDefined();
    expect(screen.getByText("project/canvas.json")).toBeDefined();
    expect(screen.getByText("claude-design serve")).toBeDefined();

    const approveBtn = screen.getByText("批准并开始构建");
    fireEvent.click(approveBtn);
    expect(approvedPayload).toEqual(samplePayload);
    expect(screen.getByText("已批准切换至构建模式 (Build)")).toBeDefined();
  });

  it("支持展开反馈输入框并提交拒绝调整建议", () => {
    let rejectFeedback: string | undefined = undefined;
    render(
      <ModeApprovalCard
        payload={samplePayload}
        onReject={(feedback) => {
          rejectFeedback = feedback;
        }}
      />
    );

    const rejectBtn = screen.getByText("调整方案 / 暂不构建");
    fireEvent.click(rejectBtn);

    const textarea = screen.getByPlaceholderText(
      "例如：先不要修改样式，只调整画板结构；或者暂不安装该依赖..."
    );
    fireEvent.change(textarea, { target: { value: "暂不要启动服务，先写好代码" } });

    const confirmBtn = screen.getByText("保持 Plan 并提交调整建议");
    fireEvent.click(confirmBtn);

    expect(rejectFeedback).toBe("暂不要启动服务，先写好代码");
    expect(screen.getByText("已保持规划")).toBeDefined();
  });
});

describe("JsonViewer 树形 JSON 预览卡", () => {
  it("渲染标题、入参与结果，并支持折叠嵌套对象", () => {
    render(
      <JsonViewer
        title="结构化查询结果"
        args={{ query: "SELECT 1", filters: { region: "华东" } }}
        result={{ rows: [{ count: 42 }], ok: true }}
        defaultOpen={true}
      />
    );

    expect(screen.getByText("结构化查询结果")).toBeDefined();
    expect(screen.getByText("已完成")).toBeDefined();
    expect(screen.getByText(/输入参数/)).toBeDefined();
    expect(screen.getByText(/执行结果/)).toBeDefined();
    expect(screen.getByText('"SELECT 1"')).toBeDefined();
    expect(screen.getByText("true")).toBeDefined();
    // depth >= 2 折叠，点击后展开展示深层数值
    fireEvent.click(screen.getByText("1 键"));
    expect(screen.getByText("42")).toBeDefined();
  });

  it("支持深层节点点击展开与折叠", () => {
    render(
      <JsonViewer
        title="嵌套载荷"
        data={{ level1: { level2: { secret: "hidden-val" } } }}
      />
    );

    // depth >= 2 默认折叠，展示键计数标签
    expect(screen.getByText("1 键")).toBeDefined();
    expect(screen.queryByText('"hidden-val"')).toBeNull();

    fireEvent.click(screen.getByText("1 键"));
    expect(screen.getByText('"hidden-val"')).toBeDefined();
  });

  it("超百条数组节点默认截断展示，支持点击显示全部", () => {
    const items = Array.from({ length: 105 }, (_, i) => `row-${i}`);
    render(<JsonViewer title="大列表" data={items} />);

    expect(screen.getByText('"row-0"')).toBeDefined();
    expect(screen.getByText('"row-99"')).toBeDefined();
    expect(screen.queryByText('"row-104"')).toBeNull();

    const expandAllBtn = screen.getByRole("button", { name: "显示全部（剩余 5 项）" });
    fireEvent.click(expandAllBtn);
    expect(screen.getByText('"row-104"')).toBeDefined();
  });
});
