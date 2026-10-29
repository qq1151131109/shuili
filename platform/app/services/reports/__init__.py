"""报表服务包：Excel、整编 HTML 与 Word 按输出格式拆分。"""

from .briefing import briefing_html
from .briefing_docx import briefing_docx
from .docx import hydrology_report_docx, integrity_report_docx
from .hydrology import hydrology_report_html
from .integrity import integrity_report_html
from .ledger import operations_ledger_report
from .topics import topics_report
from .xlsx import rainfall_report, safety_report, water_level_report

__all__ = [
    "briefing_docx",
    "briefing_html",
    "hydrology_report_docx",
    "hydrology_report_html",
    "integrity_report_docx",
    "integrity_report_html",
    "operations_ledger_report",
    "rainfall_report",
    "topics_report",
    "safety_report",
    "water_level_report",
]
