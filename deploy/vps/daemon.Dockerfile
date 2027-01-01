# ONNX Runtime's prebuilt static library requires glibc's C23 symbols (>=2.38).
FROM rust:1-trixie@sha256:6b610a3d7898d4531aee71ec90b7ac072f128c323e5719af8ff8a97fd1fbe663 AS build
RUN apt-get update && apt-get install -y --no-install-recommends cmake \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY .cargo/config.toml ./.cargo/config.toml
# Use whisper.cpp's bundled Linux bindings in this build stage.
ENV CARGO_TARGET_DIR=/build/target WHISPER_DONT_GENERATE_BINDINGS=1
COPY packages/core-rust ./packages/core-rust
COPY packages/vendor/win-custody ./packages/vendor/win-custody
COPY hosts/anima ./hosts/anima
COPY hosts/rust-daemon ./hosts/rust-daemon
RUN CARGO_INCREMENTAL=0 cargo build --release --locked -p anima-daemon

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl libgomp1 libstdc++6 libssl3t64 \
    dbus gnome-keyring libsecret-tools \
    && rm -rf /var/lib/apt/lists/*
RUN groupadd --gid 10001 anima && useradd --uid 10001 --gid anima --create-home anima \
    && mkdir -p /state /workspace /home/anima/.local/share/keyrings \
    && chown -R anima:anima /state /workspace /home/anima
COPY --from=build /build/target/release/anima-daemon /usr/local/bin/anima-daemon
COPY --chmod=755 deploy/vps/daemon-entrypoint.sh /usr/local/bin/daemon-entrypoint
ENV HOME=/home/anima XDG_DATA_HOME=/home/anima/.local/share XDG_RUNTIME_DIR=/tmp/anima-runtime
USER 10001:10001
WORKDIR /workspace
ENTRYPOINT ["/usr/local/bin/daemon-entrypoint"]
