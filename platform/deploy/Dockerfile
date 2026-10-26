FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

RUN groupadd --system ros && useradd --system --gid ros --home /app ros

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=ros:ros . .

RUN mkdir -p /data/uploads /data/backups && chown -R ros:ros /data

USER ros

EXPOSE 8796

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8796/api/health', timeout=3)"

# SQLite 单机只能 1 个 worker；PostgreSQL 可调整为 2–4 个
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8796", "--workers", "1"]
