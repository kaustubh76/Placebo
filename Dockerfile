# PLACEBO hosted copy: one container serves the API and the built frontend.
# Built by scripts/deploy_render.sh from the last commit plus deploy/seed/ (made by
# scripts/make_seed.py; never committed). No secrets are baked in: the Fireworks key is a Render
# secret file mounted at /etc/secrets/.env.
FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    PLACEBO_DATA_DIR=/var/data PLACEBO_HOSTED=1 PORT=10000
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
RUN useradd --create-home --uid 1000 placebo && mkdir -p /var/data
COPY backend backend
COPY data/loader.py data/fetch_klines.py data/
COPY trials trials
COPY bench bench
COPY --from=web /web/dist frontend/dist
COPY deploy/seed seed
COPY deploy/entrypoint.sh entrypoint.sh
EXPOSE 10000
CMD ["/app/entrypoint.sh"]
