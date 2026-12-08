# The program's build in Docker, with every input pinned: the toolchain scripts/check-build.sh uses (cargo-build-sbf
# 4.5.0, platform-tools v1.57) on a Rust image fixed by digest. scripts/verify-build.sh runs it and compares the result
# with clusters.json and with mainnet; docs/REPRODUCIBLE-BUILD.md explains it.

# The Rust image (Rust 1.98.1, Debian 13, linux/amd64; scripts/verify-build.sh builds for that platform), by digest:
# the base solana-verify's own images for Agave 4.4 use. It only builds cargo-build-sbf; the program is compiled by
# platform-tools' own Rust.
FROM rust@sha256:f31fa9eaac4e417505e10009786ec0c636558e02dff3fa662cc92c10894ba065 AS toolchain

# cargo-build-sbf 4.5.0 from crates.io, built with its own Cargo.lock.
RUN cargo install cargo-build-sbf --version 4.5.0 --locked

# platform-tools v1.57 (rustc 1.95.0-dev ae660768a), the release archive checked against its sha256 before it is
# unpacked where cargo-build-sbf looks for it (~/.cache/solana/v1.57/platform-tools).
RUN curl -sSfL https://github.com/anza-xyz/platform-tools/releases/download/v1.57/platform-tools-linux-x86_64.tar.bz2 \
      -o /tmp/platform-tools.tar.bz2 \
 && echo "b0f7af104adf726fff2a6a09ea2eb2f2d2965c92295f4d7388c08d140e0c2b00  /tmp/platform-tools.tar.bz2" | sha256sum -c - \
 && mkdir -p /root/.cache/solana/v1.57/platform-tools \
 && tar -xjf /tmp/platform-tools.tar.bz2 -C /root/.cache/solana/v1.57/platform-tools \
 && rm /tmp/platform-tools.tar.bz2

# The build: the same command as scripts/check-build.sh, on the source in the build context.
FROM toolchain AS build
COPY vendor/winterwallet /src/vendor/winterwallet
WORKDIR /src/vendor/winterwallet
RUN rm -rf target \
 && cargo-build-sbf --version \
 && cargo-build-sbf --tools-version v1.57 --manifest-path program/Cargo.toml -- --locked

# The output: only the program (docker build --output writes it to a folder on the host).
FROM scratch
COPY --from=build /src/vendor/winterwallet/target/deploy/winterwallet_program.so /
