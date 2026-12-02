FROM node:24-bookworm-slim AS node
FROM mcr.microsoft.com/playwright:v1.64.1-noble

COPY --from=node /usr/local/ /usr/local/
RUN apt-get update \
  && apt-get install -y --no-install-recommends pulseaudio pulseaudio-utils ffmpeg \
  && rm -rf /var/lib/apt/lists/*
RUN npm install --prefix /opt/minutes-bot --no-save --ignore-scripts pnpm@11.19.0 playwright@1.64.1
# Branded Chrome avoids unbranded Chromium fingerprints on x86_64 VPS hosts.
RUN if [ "$(uname -m)" = "x86_64" ]; then \
      /opt/minutes-bot/node_modules/.bin/playwright install chrome; \
    fi

ENV BOT_PLAYWRIGHT_ENTRY=/opt/minutes-bot/node_modules/playwright/index.mjs
WORKDIR /app
COPY --chown=pwuser:pwuser package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=pwuser:pwuser backend/ backend/
COPY --chown=pwuser:pwuser extension/ extension/
COPY --chown=pwuser:pwuser shared/ shared/
COPY --chown=pwuser:pwuser web/ web/
COPY --chown=pwuser:pwuser tools/ tools/
RUN /opt/minutes-bot/node_modules/.bin/pnpm install --prod --frozen-lockfile

USER pwuser
CMD ["bash", "tools/bot-spike/run-local-trial.sh"]
