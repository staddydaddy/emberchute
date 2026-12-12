#!/usr/bin/env bash
# Build EmberChute firmware exactly the way it was tested: inside the same
# Espressif Rust image upstream FreeFall's CI uses, against the committed
# Cargo.lock (crate versions pinned to what FreeFall 0.3.2 was released with).
#
# Usage: ./build-docker.sh [model]      model: gravity_560 | gravity_800 (default) | gravity_1150 | gravity_xt
# Output: target/xtensa-esp32-none-elf/release/freefall_fw_<model>          (ELF, for USB flashing)
#         target/xtensa-esp32-none-elf/release/freefall_fw_<model>.ota.bin  (for the web page's firmware update)
#
# Why pinned: building with a newer compiler or newer crates produced an image
# that boot-looped on real hardware before reaching its own logging (so the
# OTA rollback never ran). Don't `cargo update` without testing on a board over USB.
set -euo pipefail
cd "$(dirname "$0")"
MODEL="${1:-gravity_800}"
IMAGE="espressif/idf-rust:esp32_1.95.0.0"
docker run --rm --network host -u "$(id -u):$(id -g)" \
  -v "$PWD":/work -w /work \
  -e CARGO_HOME=/work/.cargo-home -e RUSTUP_HOME=/home/esp/.rustup \
  -e CARGO_INCREMENTAL=0 -e FREEFALL_MODEL="$MODEL" \
  ${GIT_COMMIT_BRANCH:+-e GIT_COMMIT_BRANCH="$GIT_COMMIT_BRANCH"} \
  ${FREEFALL_RESET_API_PASSWORD:+-e FREEFALL_RESET_API_PASSWORD="$FREEFALL_RESET_API_PASSWORD"} \
  "$IMAGE" bash -c 'git config --global --add safe.directory "*"; . /home/esp/export-esp.sh; ./ota.sh --model "$FREEFALL_MODEL"'
