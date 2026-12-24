FROM node:26.13.0-bookworm-slim AS node

FROM debian:trixie-slim AS toolchain
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    build-essential cmake pkg-config git openssh-client ca-certificates curl wget file \
    gdb clang-tidy python3 python3-yaml fonts-dejavu-core golang-go sqlite3 ffmpeg tzdata procps \
    libavcodec-dev libavformat-dev libavutil-dev libswscale-dev libswresample-dev \
    libavfilter-dev libsqlite3-dev libcurl4-openssl-dev libmbedtls-dev libuv1-dev \
    libllhttp-dev libcjson-dev libmosquitto-dev libyaml-dev zlib1g-dev \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/ /usr/local/
RUN node --version && npm --version && pkg-config --atleast-version=61 libavcodec

# Apply Oneberry's patches only to the image copy of the pinned submodule.
FROM toolchain AS media
WORKDIR /tmp/go2rtc
COPY go2rtc/ ./
COPY patches/go2rtc/ /tmp/patches/
ENV GOTOOLCHAIN=auto
RUN sh /tmp/patches/apply.sh /tmp/go2rtc \
    && go mod tidy \
    && go test ./pkg/rtsp/ ./internal/streams/ -run 'TimeFix|Snapshot' \
    && CGO_ENABLED=0 go build -buildvcs=false -trimpath -o /usr/local/bin/go2rtc .

FROM toolchain
COPY --from=media /usr/local/bin/go2rtc /usr/local/bin/go2rtc
ARG DEV_UID=1000
ARG DEV_GID=1000
RUN groupadd --gid "${DEV_GID}" vscode \
    && useradd --uid "${DEV_UID}" --gid vscode --create-home --shell /bin/bash vscode \
    && install -d -o vscode -g vscode /workspace/build /workspace/node_modules \
       /workspace/web/node_modules /etc/lightnvr /var/lib/lightnvr/data
USER vscode
WORKDIR /workspace
CMD ["sleep", "infinity"]
