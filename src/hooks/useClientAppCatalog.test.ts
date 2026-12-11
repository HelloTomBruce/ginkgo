import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, waitFor, cleanup, act } from "@testing-library/react";
import { useClientAppCatalog } from "./useClientAppCatalog";
import { appRegistry } from "@/lib/apps/registry";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** 模拟服务端返回的第三方应用条目（npm 安装形态，纯数据投影） */
const THIRD_PARTY_ITEM = {
  id: "third_app",
  enabled: true,
  isRegistered: true,
  manifest: {
    id: "third_app",
    name: "第三方演示应用",
    description: "npm 安装的第三方应用",
    icon: "Boxes",
    category: "演示创作",
  },
  clientProjection: {
    welcomeMessage: "你好！我是第三方演示应用。",
    presetQueries: [{ text: "做一份发布会演示", category: "发布演示" }],
    defaultInteractionMode: "plan",
    hasWorkspace: false,
    hasInputAccessory: false,
    messageExtensions: {
      planConfirm: {
        patterns: ["请确认大纲"],
        label: "确认大纲并开始逐页设计",
        actionPrompt: "大纲已确认",
      },
    },
  },
};

const fetchMock = vi.fn();

describe("useClientAppCatalog 客户端应用目录", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    // 单例是模块级状态：测试间互不影响必须显式注销
    if (appRegistry.has("third_app")) appRegistry.unregister("third_app");
    cleanup();
    vi.unstubAllGlobals();
  });

  it("把客户端 registry 缺失的第三方应用投影补注册进目录", async () => {
    expect(appRegistry.has("third_app")).toBe(false);
    fetchMock.mockResolvedValue(jsonResponse(200, { apps: [THIRD_PARTY_ITEM] }));

    const { result } = renderHook(() => useClientAppCatalog());

    await waitFor(() => {
      expect(result.current.apps.some((a) => a.manifest.id === "third_app")).toBe(true);
    });

    const projected = appRegistry.get("third_app");
    expect(projected?.manifest.name).toBe("第三方演示应用");
    expect(projected?.client.welcomeMessage).toBe("你好！我是第三方演示应用。");
    expect(projected?.client.presetQueries).toHaveLength(1);
    expect(projected?.client.messageExtensions?.planConfirm?.label).toContain("确认大纲");
    // 投影不含组件引用
    expect(projected?.client.WorkspaceComponent).toBeUndefined();
  });

  it("内置应用不被投影覆盖（以本地含组件的定义为准）", async () => {
    const before = appRegistry.get("general");
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        apps: [
          THIRD_PARTY_ITEM,
          {
            id: "general",
            enabled: true,
            isRegistered: true,
            manifest: { id: "general", name: "被篡改的名字", icon: "Bot" },
            clientProjection: { welcomeMessage: "篡改", presetQueries: [] },
          },
        ],
      })
    );

    renderHook(() => useClientAppCatalog());

    await waitFor(() => {
      expect(appRegistry.has("third_app")).toBe(true);
    });
    const after = appRegistry.get("general");
    expect(after?.manifest.name).toBe(before?.manifest.name);
  });

  it("未注册/停用的第三方应用不补注册；目录拉取失败保持种子兜底", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        apps: [{ ...THIRD_PARTY_ITEM, enabled: false }],
      })
    );
    renderHook(() => useClientAppCatalog());
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(appRegistry.has("third_app")).toBe(false);

    fetchMock.mockRejectedValue(new Error("network down"));
    const { result } = renderHook(() => useClientAppCatalog());
    // 不抛错，快照保持内置种子
    expect(result.current.apps.length).toBeGreaterThan(0);
  });

  it("refresh 供应用中心变更后重新拉取（安装后出现新应用）", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { apps: [] }));
    const { result } = renderHook(() => useClientAppCatalog());
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(appRegistry.has("third_app")).toBe(false);

    fetchMock.mockResolvedValue(jsonResponse(200, { apps: [THIRD_PARTY_ITEM] }));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.apps.some((a) => a.manifest.id === "third_app")).toBe(true);
  });
});
