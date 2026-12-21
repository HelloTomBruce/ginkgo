import { describe, it, expect } from "vitest";
import { APP_CLIENT_DATA_KEYS, pickClientData } from "@ginkgolab/app-sdk";
import { generalAppPackage } from "./index";
import { generalInstallPackage } from "./install";
import { generalClientData } from "./clientContract";

/**
 * D1 投影建模·双面同源断言：dev 客户端面（index 定义，含组件）与 npm 安装面
 * （install 定义，纯数据 + IIFE 合并）必须共享同一份数据面——两面漂移会得到
 * 「服务端有工具、客户端没插槽」（或反之）的半瘫应用。此前由宿主正则同键集
 * 守卫间接防护；本断言把防护前移到应用包内（单一事实来源的直接验证）。
 */
describe("app-general 双面同源", () => {
  it("index 定义与 install 定义的 L0 数据面逐键一致", () => {
    const indexData = pickClientData(generalAppPackage.client);
    const installData = pickClientData(generalInstallPackage.client);
    expect(installData).toEqual(indexData);
  });

  it("install 面数据与 generalClientData 常量同源（无第二份手写）", () => {
    const installClient = generalInstallPackage.client;
    for (const key of Object.keys(generalClientData)) {
      expect(
        installClient[key as keyof typeof installClient],
        `数据键 ${key} 双面漂移`
      ).toEqual(generalClientData[key as keyof typeof generalClientData]);
    }
  });

  it("数据面键清单覆盖 generalClientData 全部键（应用附加键在协议白名单或本断言表态）", () => {
    const declaredKeys = Object.keys(generalClientData);
    const protocolKeys = new Set([
      ...Object.keys(APP_CLIENT_DATA_KEYS),
      "sidebarTabs", // 应用级附加（spec 无组件），DataSpec 化留给 ABI-2
      "toolRenderers", // 应用级附加（仅 builtin 条目），组件渲染器在运行时面
    ]);
    for (const key of declaredKeys) {
      expect(protocolKeys.has(key), `未表态的数据键: ${key}`).toBe(true);
    }
  });
});
