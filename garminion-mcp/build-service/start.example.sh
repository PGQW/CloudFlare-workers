#!/bin/sh
# Copy to start.sh, set BUILD_TOKEN, then: sh start.sh
# Generate a token with:  openssl rand -hex 32
export BUILD_TOKEN="paste-a-long-random-token"
export DEVELOPER_KEY="/Users/pwagner/code/GarminSDK/developer_key"
# The SDK Manager installs monkeyc here; pick your SDK folder:
export MONKEYC="$(ls -d "$HOME/Library/Application Support/Garmin/ConnectIQ/Sdks/"*/bin/monkeyc | tail -1)"
export OUTPUT_DIR="$HOME/code/GarminSDK/builds"
exec node "$(dirname "$0")/server.mjs"
