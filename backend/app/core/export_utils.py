from __future__ import annotations

from collections.abc import Sequence
from typing import Any

FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def escape_spreadsheet_cell(value: object) -> str:
    """
    Neutralizes CSV/XLSX spreadsheet formula injection by prefixing any string
    starting with '=', '+', '-', '@', tab, or carriage return with a single quote.
    """
    text = "" if value is None else str(value)
    if text and text[0] in FORMULA_PREFIXES:
        return "'" + text
    return text


def append_safe_xlsx_row(ws: Any, values: Sequence[object]) -> None:
    """
    Appends a row to an openpyxl worksheet, escaping formula-triggering string cells
    and explicitly setting cell.data_type = 's' for all string values.
    """
    sanitized = [escape_spreadsheet_cell(v) if isinstance(v, str) else v for v in values]
    ws.append(sanitized)
    row_idx = ws.max_row
    for col_idx, raw in enumerate(values, start=1):
        if isinstance(raw, str):
            cell = ws.cell(row=row_idx, column=col_idx)
            cell.data_type = "s"
