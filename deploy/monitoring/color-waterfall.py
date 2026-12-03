"""Apply Cadenza's chart palette to Grafana 13.2.4's native trace renderer."""

import hashlib
import json
from pathlib import Path
import sys

# Grafana's classic palette, in the order shown by the category charts.
COLORS = {
    "apple-music": "#73BF69",
    "compute": "#F2CC0C",
    "database": "#5794F2",
    "ml-service": "#FF9830",
    "openai": "#F2495C",
}
UPSTREAM_SHA256 = "8ff8cb430b137109ed6bd237908d4e2f2984f498a14218eeb29fc301b84a3c8f"


def patch(source):
    if hashlib.sha256(source).hexdigest() != UPSTREAM_SHA256:
        raise ValueError("Grafana trace bundle changed. Revalidate the category color patch.")
    bundle = source.decode()
    # Use only recognized span categories. Untagged spans keep Grafana's normal service color.
    helper = f"""
const cadenzaCategoryColors = new Map(Object.entries({json.dumps(COLORS)}));
function cadenzaSpanColor(span) {{
  const category = span.tags?.find(tag => tag.key === "cadenza.category")?.value;
  return cadenzaCategoryColors.get(category);
}}
"""
    edits = [
        ("function Ot(e,t){", helper + "function Ot(e,t){"),
        ("const Ee=Ot(y,ie)", "const Ee=cadenzaSpanColor(t)??Ot(y,ie)"),
        ("color:Ot((0,Ze.c)(xe.process),ie)", "color:cadenzaSpanColor(xe)??Ot((0,Ze.c)(xe.process),ie)"),
        ("const ze=Ot(c,je)", "const ze=cadenzaSpanColor(t)??Ot(c,je)"),
        # The overview canvas caches colors by key. Use a fixed color as the key
        # for categorized spans, leaving service-based lookup in place for the rest.
        ("valueWidth:e.duration,serviceName:(0,Ze.c)(e.process)", "valueWidth:e.duration,serviceName:cadenzaSpanColor(e)??(0,Ze.c)(e.process)"),
        (
            "const c=d=>er(d,r);or(i.current",
            "const c=d=>/^#[0-9a-f]{6}$/i.test(d)?[1,3,5].map(offset=>parseInt(d.slice(offset,offset+2),16)):er(d,r);or(i.current",
        ),
    ]
    for anchor, replacement in edits:
        if bundle.count(anchor) != 1:
            raise ValueError(f"Expected one Grafana renderer anchor: {anchor}")
        bundle = bundle.replace(anchor, replacement, 1)
    return bundle


if __name__ == "__main__":
    source, output = map(Path, sys.argv[1:])
    output.write_text(patch(source.read_bytes()), encoding="utf-8")
