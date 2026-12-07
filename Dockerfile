# Stage 1: Build React + Vite SPA
FROM node:22-slim AS frontend-builder
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Unified FastAPI server serving API + built frontend
FROM python:3.11-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TEAMSYNC_AUTH_MODE=strict \
    TEAMSYNC_COOKIE_SECURE=auto \
    TEAMSYNC_TRUST_PROXY=1 \
    TEAMSYNC_DATA_ROOT=/data \
    TEAMSYNC_FRONTEND_DIST=/app/frontend/dist

WORKDIR /app
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend/ /app/backend/
COPY --from=frontend-builder /build/frontend/dist /app/frontend/dist

RUN useradd --create-home --uid 10001 teamsync \
    && mkdir -p /data \
    && chown -R teamsync:teamsync /app /data

USER teamsync
VOLUME ["/data"]
EXPOSE 8000

CMD ["uvicorn", "backend.app.main:app", "--host", "0.0.0.0", "--port", "8000"]
