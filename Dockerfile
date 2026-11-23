FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV HOSTNAME=0.0.0.0
ENV PORT=47231
ENV NEXT_TELEMETRY_DISABLED=1
# Render's free plan has 512 MB of RAM for Node and ffmpeg together: cap V8's
# heap well below that.
ENV NODE_OPTIONS=--max-old-space-size=256
# glibc: one arena and small mmap/trim thresholds hand freed image and video
# buffers straight back to the OS instead of letting RSS ratchet up (also
# inherited by the ffmpeg child process).
ENV MALLOC_ARENA_MAX=1
ENV MALLOC_TRIM_THRESHOLD_=131072
ENV MALLOC_MMAP_THRESHOLD_=131072
EXPOSE 47231

# Run Next directly (no npm wrapper process) so it gets signals and uses less RAM.
CMD ["sh", "-c", "exec node node_modules/next/dist/bin/next start --hostname 0.0.0.0 --port ${PORT:-47231}"]
