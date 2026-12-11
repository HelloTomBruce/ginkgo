import type { AppClientContract } from "@ginkgolab/app-sdk";
import { DesignStudioViewer } from "./client/DesignStudioViewer";

// manifest 与客户端契约的纯数据部分收敛到服务端安全文件（单一事实来源）：
// manifestMeta / clientContract 同时被本文件（workspace 完整形态）与
// ./install.ts（npm 安装形态）消费，防止双份声明漂移。
export { designManifest } from "./manifestMeta";
import { designClientData } from "./clientContract";

export const designClient: AppClientContract = {
  ...designClientData,
  WorkspaceComponent: DesignStudioViewer,
};
