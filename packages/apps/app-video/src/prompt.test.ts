import { describe, expect, it } from "vitest";
import type { AppServerContext } from "@ginkgolab/app-sdk";
import { buildVideoSystemPrompt } from "./prompt";

function makeCtx(mode: AppServerContext["mode"]): AppServerContext {
  return {
    appId: "video",
    sessionId: "prompt-test",
    mode,
    messages: [],
    userQuery: "",
    workspace: { appId: "video", sandboxDir: "/tmp/sandbox/video/prompt-test" },
  };
}

describe("buildVideoSystemPrompt（七段构造，两态差异化）", () => {
  const planPrompt = buildVideoSystemPrompt(makeCtx("plan"));
  const buildPrompt = buildVideoSystemPrompt(makeCtx("build"));

  it("快照锁定（变更需显式评审）", () => {
    expect(planPrompt).toMatchSnapshot();
    expect(buildPrompt).toMatchSnapshot();
  });

  it("两态共享：确定性红线 / 复用优先 / 安全区 / 沙箱目录", () => {
    for (const p of [planPrompt, buildPrompt]) {
      expect(p).toContain("Date.now()");
      expect(p).toContain("window.__timelines");
      expect(p).toContain("fromTo");
      expect(p).toContain("registry");
      expect(p).toContain("90%");
      expect(p).toContain("/tmp/sandbox/video/prompt-test");
    }
  });

  it("plan 档：方案卡 DSL 契约 + 不提前建工程", () => {
    expect(planPrompt).toContain("```ginkgo");
    expect(planPrompt).toContain("StorylineCard(");
    expect(planPrompt).toContain("StyleBoardCard(");
    expect(planPrompt).toContain("保持方案阶段");
    expect(planPrompt).toContain("不出代码");
    expect(planPrompt).not.toContain("video_render（后台作业");
  });

  it("build 档：预览阶梯五步 + 后台渲染语义", () => {
    expect(buildPrompt).toContain("风格帧（L1b）");
    expect(buildPrompt).toContain("关键帧故事板（L3）");
    expect(buildPrompt).toContain("video_render_status");
    expect(buildPrompt).toContain("check 全绿是 snapshot/render 的前置条件");
    expect(buildPrompt).not.toContain("不出代码");
  });

  it("能力宣称不越界（无配音生成 / 无 website capture）", () => {
    expect(planPrompt).toContain("不能生成配音/音乐素材");
    expect(planPrompt).toContain("不能访问网络页面");
  });
});
