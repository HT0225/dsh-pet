# -*- coding: utf-8 -*-
"""Generate the ADC12-F weight ledger workbook from the supplied CSV data."""
from datetime import datetime

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

HEADERS = ["序号", "名称", "重量(KG)", "生产日期", "炉号"]

# Copied verbatim from the user's message (note: the dash in ADC12‑F / L2‑2 is U+2011).
RAW = """1,ADC12‑F,961.5,20261025,L2‑2
2,ADC12‑F,1010,20261025,L2‑2
3,ADC12‑F,1000,20261025,L2‑2
4,ADC12‑F,1016,20261025,L2‑2
5,ADC12‑F,1017,20261025,L2‑2
6,ADC12‑F,1024.5,20261025,L2‑2
7,ADC12‑F,1001.5,20261025,L2‑2
8,ADC12‑F,963,20261029,L2‑1
9,ADC12‑F,974,20261029,L2‑1
10,ADC12‑F,977.5,20261029,L2‑1
11,ADC12‑F,990,20261029,L2‑1
12,ADC12‑F,967.5,20261029,L2‑1
13,ADC12‑F,991.5,20261029,L2‑1
14,ADC12‑F,988.5,20261029,L2‑1
15,ADC12‑F,1004.5,20261029,L2‑1
16,ADC12‑F,1003.5,20261029,L2‑1
17,ADC12‑F,996.5,20261029,L2‑1
18,ADC12‑F,1012,20261029,L2‑1
19,ADC12‑F,1016,20261029,L2‑1
20,ADC12‑F,1007.5,20261029,L2‑1
21,ADC12‑F,1006,20261029,L2‑1
22,ADC12‑F,1002,20261029,L2‑1
23,ADC12‑F,1012,20261029,L2‑1
24,ADC12‑F,1002.5,20261029,L2‑1
25,ADC12‑F,1002.5,20261029,L2‑1
26,ADC12‑F,1004,20261029,L2‑1
27,ADC12‑F,1006,20261029,L2‑1
28,ADC12‑F,996.5,20261029,L2‑1
29,ADC12‑F,1024,20261029,L2‑1
30,ADC12‑F,1002.5,20261029,L2‑1
31,ADC12‑F,1019,20261029,L2‑1
32,ADC12‑F,1016.5,20261029,L2‑1
33,ADC12‑F,1033,20261029,L2‑1
34,ADC12‑F,1025,20261029,L2‑1
35,ADC12‑F,1033.5,20261029,L2‑1
36,ADC12‑F,997.5,20261029,L2‑1
37,ADC12‑F,1033,20261029,L2‑1
38,ADC12‑F,1028,20261029,L2‑1"""


def parse_weight(text):
    return float(text) if "." in text else int(text)


rows = []
for line in RAW.strip().splitlines():
    seq, name, weight, prod_date, furnace = line.split(",")
    rows.append(
        (
            int(seq),
            name,
            parse_weight(weight),
            datetime.strptime(prod_date, "%Y%m%d"),
            furnace,
        )
    )

OUT = r"E:\dsh-pet-HT\生产数据明细.xlsx"

wb = Workbook()
ws = wb.active
ws.title = "生产明细"

ws.append(HEADERS)
for row in rows:
    ws.append(row)

# --- formatting ---
header_fill = PatternFill("solid", fgColor="D9E1F2")
header_font = Font(bold=True, size=11)
thin = Side(style="thin", color="B0B0B0")
border = Border(left=thin, right=thin, top=thin, bottom=thin)

for cell in ws[1]:
    cell.fill = header_fill
    cell.font = header_font
    cell.alignment = Alignment(horizontal="center", vertical="center")
    cell.border = border
ws.row_dimensions[1].height = 24

for r in range(2, ws.max_row + 1):
    for c in range(1, ws.max_column + 1):
        cell = ws.cell(row=r, column=c)
        cell.border = border
        cell.alignment = Alignment(
            horizontal="center" if c in (1, 2, 4, 5) else "right",
            vertical="center",
        )
    ws.cell(row=r, column=4).number_format = "yyyymmdd"

for col, width in zip("ABCDE", (8, 14, 14, 14, 12)):
    ws.column_dimensions[col].width = width

ws.freeze_panes = "A2"
ws.auto_filter.ref = f"A1:E{ws.max_row}"

wb.save(OUT)

# --- verification: reopen and compare against source ---
check = load_workbook(OUT, data_only=False)
cs = check["生产明细"]
assert cs.max_row == len(rows) + 1, cs.max_row
assert cs.max_column == 5, cs.max_column
assert [c.value for c in cs[1]] == HEADERS
for i, expected in enumerate(rows, start=2):
    actual = tuple(cs.cell(row=i, column=j).value for j in range(1, 6))
    assert actual == expected, (i, actual, expected)
    assert cs.cell(row=i, column=4).is_date
    assert isinstance(cs.cell(row=i, column=3).value, (int, float))

total = sum(r[2] for r in rows)
print(f"OK: {OUT}")
print(f"rows={len(rows)}, columns={cs.max_column}, total_weight={total} KG")
group_a = sum(1 for r in rows if r[3].strftime("%Y%m%d") == "20261025")
group_b = sum(1 for r in rows if r[3].strftime("%Y%m%d") == "20261029")
print(f"groups: 20261025 = {group_a} rows; 20261029 = {group_b} rows")
