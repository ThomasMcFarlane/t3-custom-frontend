FROM node:24.22.2-bookworm-slim

LABEL org.opencontainers.image.source="https://github.com/ThomasMcFarlane/t3-custom-frontend" \
      org.opencontainers.image.licenses="MIT"

ENV PYTHONDONTWRITEBYTECODE=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
COPY src/ ./

USER 1000:1000

EXPOSE 5173 9464

CMD ["node", "/app/server.mjs"]
