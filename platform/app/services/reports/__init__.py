"""报表服务包：Excel、整编 HTML 与 Word 按输出格式拆分。"""

from .docx import integrity_report_docx
from .integrity import integrity_report_html
from .xlsx import rainfall_report, safety_report, water_level_report

__all__ = [
    "integrity_report_docx",
    "integrity_report_html",
    "rainfall_report",
    "safety_report",
    "water_level_report",
]
