# Silvia Money: immagine unica (frontend compilato + backend FastAPI).
FROM node:22-alpine AS web
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    SILVIA_DATA_DIR=/data SILVIA_STATIC_DIR=/app/frontend/dist TZ=Europe/Rome
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./
COPY --from=web /web/dist /app/frontend/dist
RUN useradd -r -u 1000 silvia && mkdir -p /data && chown silvia /data
USER silvia
VOLUME ["/data"]
EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=5s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8000/api/auth/status')"
CMD ["python", "-m", "uvicorn", "silvia.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
