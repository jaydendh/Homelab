# The office server. One worker only: who is in the office lives in memory.
FROM python:3.12-slim

# No .pyc files (the root filesystem is read-only in the pod), and logs show up at once.
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Requirements first, so the install layer is cached until they change.
COPY requirements.txt /app
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app

RUN useradd --create-home --uid 1000 appuser
USER appuser

EXPOSE 8000

# Exactly one worker: a second one would have its own, different office.
# --timeout-graceful-shutdown 2: an open stream (/api/stream) never ends by itself,
# so without it a stop would wait for the browser.
# OFFICE_TOKEN comes from the environment at run time and is never in the image.
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--timeout-graceful-shutdown", "2"]
