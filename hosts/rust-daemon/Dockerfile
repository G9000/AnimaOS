# Build with the repository root as context:
# docker build -f hosts/rust-daemon/Dockerfile -t anima-daemon:staging .

FROM cgr.dev/chainguard/rust:latest-dev AS builder

USER root
RUN apk add --no-cache build-base cmake
WORKDIR /workspace

COPY Cargo.toml Cargo.lock ./
COPY .cargo/config.toml ./.cargo/config.toml
# Use whisper.cpp's bundled Linux bindings in this build stage.
ENV CARGO_TARGET_DIR=/workspace/target WHISPER_DONT_GENERATE_BINDINGS=1
COPY packages/core-rust ./packages/core-rust
COPY packages/vendor/win-custody ./packages/vendor/win-custody
COPY hosts/anima ./hosts/anima
COPY hosts/rust-daemon ./hosts/rust-daemon

RUN cargo build --release --locked -p anima-daemon

FROM cgr.dev/chainguard/wolfi-base:latest AS runtime

RUN apk add --no-cache ca-certificates libgomp libstdc++

RUN addgroup -S anima && adduser -S -D -H -s /sbin/nologin -u 10001 -G anima anima
WORKDIR /app

COPY --from=builder /workspace/target/release/anima-daemon /usr/local/bin/anima-daemon

ENV ANIMAOS_RS_HOST=0.0.0.0
ENV ANIMAOS_RS_PORT=8080

EXPOSE 8080

USER anima

CMD ["/usr/local/bin/anima-daemon"]
