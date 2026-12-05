#!/usr/bin/env python3
"""参考实现驱动器（**仅用于 parity 测试**，运行时永不调用）。

跑上游 `scripts/self_check.py` 的 verify()，输出 JSON 错误列表与规范控制器，
供 `src/checks/selfCheck.test.ts` 与 TypeScript 移植版逐条比对。

用法：
    python3 test-fixtures/checks/self_check_ref.py [--offline] <file.html>
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent.parent / "scripts" / "self_check.py"
TEMPLATE = HERE.parent.parent / "assets" / "template-motion.html"


def load_module():
    spec = importlib.util.spec_from_file_location("self_check_ref", SCRIPT)
    if spec is None or spec.loader is None:
        raise SystemExit(f"cannot load {SCRIPT}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main(argv: list[str]) -> int:
    offline = "--offline" in argv
    files = [arg for arg in argv[1:] if not arg.startswith("--")]
    if len(files) != 1:
        print("usage: self_check_ref.py [--offline] <file.html>", file=sys.stderr)
        return 2
    module = load_module()
    result: dict[str, object] = {"file": Path(files[0]).name, "offline": offline}
    try:
        result["canonical"] = module.canonical_controller()
        result["errors"] = module.verify(Path(files[0]), offline=offline)
    except Exception as exc:  # noqa: BLE001 - 与上游 main() 的容错对齐
        result["error"] = str(exc)
    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
