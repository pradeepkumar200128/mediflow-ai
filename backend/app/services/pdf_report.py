"""Pure-Python PDF 1.4 report builder for MediFlow AI operational exports (zero external dependencies)."""

from typing import List, Sequence, Tuple


def _pdf_escape(text: str) -> str:
    safe = (
        str(text or "")
        .replace("\\", "\\\\")
        .replace("(", "\\(")
        .replace(")", "\\)")
        .replace("₹", "INR ")
    )
    return safe.encode("latin-1", errors="replace").decode("latin-1")


def build_operational_pdf(
    title: str,
    subtitle: str,
    summary_pairs: Sequence[Tuple[str, str]],
    table_headers: Sequence[str],
    table_rows: Sequence[Sequence[str]],
    footer_note: str,
) -> bytes:
    """
    Generate a standards-compliant multi-page PDF 1.4 binary document with Helvetica Type1 fonts
    and exact cross-reference offsets.
    """
    lines: List[Tuple[str, int, str]] = []  # (font_tag F1|F2, size, text)
    lines.append(("F2", 15, title[:95]))
    lines.append(("F1", 9, subtitle[:115]))
    lines.append(("F1", 8, "-" * 110))
    if summary_pairs:
        lines.append(("F2", 10, "Key Operational Metrics"))
        for k, v in summary_pairs:
            lines.append(("F1", 9, f"  {k}: {v}"[:115]))
        lines.append(("F1", 8, "-" * 110))

    if table_headers:
        col_count = max(1, len(table_headers))
        col_w = max(12, min(28, 102 // col_count))
        fmt_row = lambda cols: " | ".join(str(c or "")[:col_w].ljust(col_w) for c in cols)
        lines.append(("F2", 9, fmt_row(table_headers)))
        lines.append(("F1", 8, "-" * 110))
        for r in table_rows[:180]:
            lines.append(("F1", 8, fmt_row(r)))
    else:
        lines.append(("F1", 9, "No tabular rows in this filtered scope."))

    lines.append(("F1", 8, "-" * 110))
    lines.append(("F1", 8, footer_note[:115]))

    # Paginate (~48 lines per US Letter page)
    lines_per_page = 48
    pages_lines: List[List[Tuple[str, int, str]]] = [
        lines[i : i + lines_per_page] for i in range(0, len(lines), lines_per_page)
    ] or [lines]

    objects: List[bytes] = []

    # 1: Catalog, 2: Pages (placeholder updated after pages built), 3: F1 Helvetica, 4: F2 Helvetica-Bold
    objects.append(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
    objects.append(b"")  # placeholder for 2 0 obj
    objects.append(b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n")
    objects.append(b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n")

    page_obj_ids: List[int] = []
    next_id = 5
    for p_idx, p_lines in enumerate(pages_lines, start=1):
        content_ops = ["BT"]
        y = 752
        for font_tag, size, text in p_lines:
            content_ops.append(f"/{font_tag} {size} Tf")
            content_ops.append(f"1 0 0 1 42 {y} Tm")
            content_ops.append(f"({_pdf_escape(text)}) Tj")
            y -= 14 if size <= 10 else 18
        content_ops.append(f"/F1 8 Tf 1 0 0 1 42 28 Tm (MediFlow AI Operational Report · Page {p_idx}/{len(pages_lines)}) Tj")
        content_ops.append("ET")
        stream_bytes = "\n".join(content_ops).encode("latin-1", errors="replace")

        content_id = next_id
        page_id = next_id + 1
        next_id += 2
        page_obj_ids.append(page_id)

        objects.append(
            f"{content_id} 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"\nendstream\nendobj\n"
        )
        objects.append(
            (
                f"{page_id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                f"/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {content_id} 0 R >>\nendobj\n"
            ).encode("ascii")
        )

    kids_str = " ".join(f"{pid} 0 R" for pid in page_obj_ids)
    objects[1] = f"2 0 obj\n<< /Type /Pages /Kids [{kids_str}] /Count {len(page_obj_ids)} >>\nendobj\n".encode("ascii")

    # Assemble PDF with byte-accurate xref table
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: List[int] = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)

    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        (
            f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\n"
            f"startxref\n{xref_pos}\n%%EOF\n"
        ).encode("ascii")
    )
    return bytes(out)
