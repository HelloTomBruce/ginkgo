#!/usr/bin/env python3
"""参考实现驱动器（**仅用于 parity 测试**，运行时永不调用）。

把上游 `scripts/export_svg.py` 的前两段管线跑一遍，以一个 JSON 对象输出各阶段
产物，供 `src/exporter/xml.test.ts` / `css.test.ts` 与 TypeScript 移植版逐字节比对。

管线顺序（与 export_svg_document 一致）：
    extract → xmlify → entities → comments → viewbox → xmlns → root_id
    → rules/names → diagram css (+system-fonts 变体) → inline_anim → merged

用法：
    python3 test-fixtures/export/helpers_ref.py <file.html>
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent.parent / "scripts" / "export_svg.py"


def load_module():
    spec = importlib.util.spec_from_file_location("export_svg_ref", SCRIPT)
    if spec is None or spec.loader is None:  # pragma: no cover - 环境异常
        raise SystemExit(f"cannot load {SCRIPT}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: helpers_ref.py <file.html>", file=sys.stderr)
        return 2
    path = Path(argv[1])
    module = load_module()
    html = path.read_text(encoding="utf-8")
    result: dict[str, object] = {"file": path.name}
    try:
        slug = module.slug_for(path)
        root_id = f"{slug}-root"
        result["slug"] = slug

        extracted = module.extract_first_svg(html)
        result["extract"] = extracted

        xmlified = module.xmlify_attributes(extracted)
        result["xmlify"] = xmlified

        normalized = module.normalize_html_entities(xmlified)
        result["entities"] = normalized

        result["comments"] = module.xml_safe_comments(normalized)

        module.ensure_viewbox(normalized)

        with_xmlns = module.ensure_xmlns(normalized)
        result["xmlns"] = with_xmlns

        opening = module.START_TAG_RE.match(with_xmlns)
        original_root_id = ""
        if opening is not None:
            for attribute in module.TAG_ATTR_RE.finditer(opening.group(2)):
                if attribute.group(2) == "id" and attribute.group(4) is not None:
                    original_root_id = module.decode_xml_references(attribute.group(4)[1:-1])
                    break
        result["original_root_id"] = original_root_id

        rooted = module.set_root_id(with_xmlns, root_id)
        result["root_id_set"] = rooted

        rules = module._html_css_rules(html)
        names = module._keyframe_names(rules, root_id)
        result["names"] = names

        css = module.diagram_css_from_html(html, root_id, original_root_id, False)
        result["css"] = css

        css_system = module.diagram_css_from_html(html, root_id, original_root_id, True)
        result["css_system"] = css_system

        inline_anim = module.namespace_inline_animations(rooted, names)
        result["inline_anim"] = inline_anim

        merged = module.merge_style_into_defs(inline_anim, css, False)
        result["merged"] = merged

        merged_system = module.merge_style_into_defs(inline_anim, css_system, True)
        result["merged_system"] = merged_system

        # 收尾段（与上游管线同序，但跳过 namespace_defs_ids——移植版有意延后）
        comments_svg = module.xml_safe_comments(merged)
        rgba = module.normalize_rgba_presentation_attrs(comments_svg)
        result["rgba"] = rgba

        gate_error = None
        try:
            module.assert_export_gate(rgba)
        except ValueError as exc:
            gate_error = str(exc)
        result["gate_error"] = gate_error

        document = '<?xml version="1.0" encoding="UTF-8"?>\n' + rgba + "\n"
        import xml.etree.ElementTree as ET

        xml_error = None
        try:
            ET.fromstring(document)
        except ET.ParseError as exc:
            xml_error = f"exported SVG is not well-formed XML: {exc}"
        result["xml_error"] = xml_error
        if gate_error is None and xml_error is None:
            result["document"] = document
    except (ValueError, OSError) as exc:
        result["error"] = str(exc)
    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
