/**
 * MySQL connection pinning 门控集成测试（Phase 0 / T0.2）。
 *
 * ⚠️ 仅在 TEST_MYSQL_URL 环境变量存在时运行（describe.skipIf 门控）：
 *    TEST_MYSQL_URL=mysql://user:pass@127.0.0.1:3306/db npx vitest run ...
 * 无 env 时整组跳过；本测试禁止安装依赖或连接任何真实 MySQL（除测试者显式提供的 env）。
 *
 * 背景假设（未证实，矩阵 T0.2 记录）：mysqlDialect.connect 返回 pool（connectionLimit:2），
 * readOnlyQuery 的 SET SESSION max_execution_time / START TRANSACTION READ ONLY /
 * 业务查询逐条经 pool.query 下发——若 mysql2 连接池在语句间轮换物理连接，
 * 则 SESSION 级设置（超时上限）与 READ ONLY 事务会落空。本测试用
 * `SELECT CONNECTION_ID()` 的两次执行作为同一物理连接的**间接证据**：
 * CONNECTION_ID 在同一物理连接生命周期内恒定，两次结果不一致即证明发生了
 * 连接轮换（pinning 失效）；两次一致只能证明串行场景下未轮换，不能证明
 * 并发场景的亲和性——故只作间接证据，不作完备证明。
 */
import { describe, it, expect } from "vitest";
import { mysqlDialect } from "./mysqlDialect";

const TEST_MYSQL_URL = process.env.TEST_MYSQL_URL;

describe.skipIf(!TEST_MYSQL_URL)(
  "MySQL readOnlyQuery connection pinning（同物理连接间接证据）",
  () => {
    it("两次 readOnlyQuery 的 CONNECTION_ID() 一致（SET SESSION/事务/查询未跨连接轮换）", async () => {
      const client = await mysqlDialect.connect(TEST_MYSQL_URL as string);
      try {
        // 第一次：SET SESSION max_execution_time=5000 → START TRANSACTION READ ONLY
        //          → SELECT CONNECTION_ID() → COMMIT
        const r1 = await mysqlDialect.readOnlyQuery(
          client,
          "SELECT CONNECTION_ID() AS cid"
        );
        // 第二次：完整重复同一流程
        const r2 = await mysqlDialect.readOnlyQuery(
          client,
          "SELECT CONNECTION_ID() AS cid"
        );

        expect(r1.rows).toHaveLength(1);
        expect(r2.rows).toHaveLength(1);

        const cid1 = Number(r1.rows[0]?.cid);
        const cid2 = Number(r2.rows[0]?.cid);
        expect(Number.isFinite(cid1)).toBe(true);
        expect(cid1).toBeGreaterThan(0);
        // 同一物理连接 ⇒ 同一 CONNECTION_ID；不一致 ⇒ pinning 已失效
        expect(cid1).toBe(cid2);
      } finally {
        await client.close();
      }
    });

    it("同一次 readOnlyQuery 内查询与事务在发起时已建立连接（CONNECTION_ID 可取回）", async () => {
      const client = await mysqlDialect.connect(TEST_MYSQL_URL as string);
      try {
        // START TRANSACTION READ ONLY 之后立刻查询：若事务与查询落在不同连接，
        // READ ONLY 事务中的 SELECT 本应仍可执行（只读事务允许 SELECT），
        // 因此此用例仅验证流程贯通 + ID 可取回，与上一用例共同构成间接证据。
        const r = await mysqlDialect.readOnlyQuery(
          client,
          "SELECT CONNECTION_ID() AS cid, @@SESSION.max_execution_time AS met"
        );
        expect(r.rows).toHaveLength(1);
        expect(Number(r.rows[0]?.cid)).toBeGreaterThan(0);
        // SET SESSION max_execution_time=5000 在同一会话内应可读回（若连接被轮换则不保证）
        expect(Number(r.rows[0]?.met)).toBe(5000);
      } finally {
        await client.close();
      }
    });
  }
);
