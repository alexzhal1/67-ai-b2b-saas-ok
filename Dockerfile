FROM python:3.12-slim-bookworm

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY dispatch ./dispatch
COPY benchmark.py benchmark-results.json ./

USER 65534:65534
EXPOSE 8080
CMD ["python", "-m", "uvicorn", "dispatch.web:app", "--host", "0.0.0.0", "--port", "8080"]
