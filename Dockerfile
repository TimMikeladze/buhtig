# buhtig is one Bun binary plus git. Build it, then run it on a small image that has git.
FROM oven/bun:1.4 AS build
WORKDIR /src
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/dist/buhtig /usr/local/bin/buhtig
# The data dir holds buhtig.db and repos/; mount a volume here.
VOLUME ["/data"]
ENV BUHTIG_DATA=/data PORT=7070 NODE_ENV=production
EXPOSE 7070
# Behind a TLS-terminating proxy, also set BUHTIG_TRUST_PROXY=1 and pass X-Forwarded-Proto through.
ENTRYPOINT ["buhtig"]
CMD ["serve", "--host", "0.0.0.0"]
