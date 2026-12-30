# Build locally with docker build -t ops-studio-skill-runtime:1 scripts/skill-runtime
FROM node:24-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 bash coreutils \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /skill
USER 65532:65532
