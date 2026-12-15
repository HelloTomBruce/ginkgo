import { NextRequest, NextResponse } from "next/server";

/**
 * API 鉴权代理（部署模式；Next.js 16 起 middleware 约定更名为 proxy，功能不变）。
 *
 * 配置环境变量 GINKGO_API_AUTH_TOKEN 后，所有 /api/* 请求必须携带
 * `Authorization: Bearer <token>`；未配置时放行（本地开发零负担）。
 * 前端在「设置 → 模型配置 → 访问令牌」中配置，随所有 API 请求头自动携带。
 */
export function proxy(request: NextRequest) {
  const token = process.env.GINKGO_API_AUTH_TOKEN;
  if (!token) return NextResponse.next();

  const auth = request.headers.get("authorization");
  if (auth === `Bearer ${token}`) return NextResponse.next();

  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

export const config = {
  matcher: ["/api/:path*"],
};
