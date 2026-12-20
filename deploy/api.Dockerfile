FROM python:3.11-slim-bookworm@sha256:239247b4474bd06f64928957080b8b3f0e6b889288c1d1c9cbe77ad489628254

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libgomp1 \
    && rm -rf /var/lib/apt/lists/*
COPY backend/requirements.txt backend/constraints-deploy.txt ./
RUN python -m pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu -c constraints-deploy.txt torch \
    && python -m pip install --no-cache-dir -c constraints-deploy.txt -r requirements.txt
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin skillbridge \
    && install -d -o skillbridge -g skillbridge /data /model-cache
COPY backend/app ./app
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
