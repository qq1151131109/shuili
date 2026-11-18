"""报表服务包：Excel、整编 HTML 与 Word 按输出格式拆分。"""

from .briefing import briefing_html
from .briefing_docx import briefing_docx
from .deformation import deformation_report_docx
from .docx import hydrology_report_docx, integrity_report_docx
from .hydrology import hydrology_report_html
from .integrity import integrity_report_html
from .ledger import operations_ledger_report
from .object import combined_report_docx, object_report_docx
from .topics import topics_report
from .xlsx import rainfall_report, safety_report, water_level_report

__all__ = [
    "briefing_docx",
    "briefing_html",
    "combined_report_docx",
    "deformation_report_docx",
    "hydrology_report_docx",
    "hydrology_report_html",
    "integrity_report_docx",
    "integrity_report_html",
    "object_report_docx",
    "operations_ledger_report",
    "rainfall_report",
    "topics_report",
    "safety_report",
    "water_level_report",
]
