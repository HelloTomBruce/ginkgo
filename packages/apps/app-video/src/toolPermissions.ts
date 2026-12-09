import type { AppPermission } from "@ginkgolab/app-sdk";

/**
 * video 工具 → 所需权限的单一事实来源（权限模型 v1：default deny）。
 * index.ts（静态定义）与 install.ts（npm 安装定义）共用本映射，防止两处漂移。
 *
 * 词汇表约束：AppPermission 无「只读查询」桶——video_render_status /
 * video_timeline 这类只读命令也须归入某个域才能通过 default deny 门禁；
 * 沙箱/CLI 类操作统一归 workspace（文件域）与 shell（命令域）。
 */
export const videoToolPermissions: Record<string, AppPermission> = {
  read_file: "workspace.write",
  list_dir: "workspace.write",
  request_build_permission: "workspace.write",
  write_file: "workspace.write",
  edit_file: "workspace.write",
  run_command: "shell.execute",
  checkpoint: "workspace.write",
  video_register_project: "workspace.write",
  video_check: "workspace.read",
  video_timeline: "workspace.read",
  video_render_status: "workspace.read",
  // video_stage 纯 fs 只读推导（deriveVideoStage 无任何写操作），与三个只读
  // 兄弟工具同桶——default deny 下只读工具需要显式 workspace.read 放行
  video_stage: "workspace.read",
  video_snapshot: "shell.execute",
  video_snapshot_strip: "shell.execute",
  video_render: "shell.execute",
  video_preview_link: "shell.execute",
};
