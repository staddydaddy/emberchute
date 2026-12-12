#!/usr/bin/env bash
# Build the EmberChute iPhone app: compile-check (no signing). Same web app (../www) as the Android app; native code in
# ios/native/GrillPlugin.swift. The Xcode project is generated here with the Capacitor CLI (Swift Package Manager, so the
# Mac needs no Node or CocoaPods), copied to a Mac over SSH, and compiled there with Xcode.
# Needs: Node.js 20+ and python3 with Pillow here; a Mac with Xcode reachable by SSH key.
# Environment:
#   EC_MAC=user@host   the Mac (required)
#   EC_ENV=<file>      sourced first (PATH etc. for this machine)
#   BUILD_DIR=<dir>    disposable build tree (default: app/.build-ios)
#   EC_BUNDLE=<id>     bundle id (default io.github.staddydaddy.emberchute; use your own to sign and ship)
# Signing / TestFlight is not scripted: it needs your own Apple developer team and an App Store Connect app record.
# The app uses the Hotspot Configuration capability (Grill rescue), so enable it on your bundle id.
# Usage: ./build.sh [version]
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
VER="${1:-0.3.3}"
BUNDLE="${EC_BUNDLE:-io.github.staddydaddy.emberchute}"
MAC="${EC_MAC:?set EC_MAC=user@your-mac}"; MDIR=emberchute-ios
[ -n "${EC_ENV:-}" ] && . "$EC_ENV"
P="${BUILD_DIR:-$SRC/.build-ios}"; mkdir -p "$P"; cd "$P"
if [ ! -f package.json ]; then
  cat > package.json <<'J'
{ "name": "emberchute-ios", "version": "1.0.0", "private": true,
  "dependencies": { "@capacitor/ios": "9.1.0", "@capacitor/cli": "^9.1.0", "@capacitor/core": "9.1.0" } }
J
fi
[ -d node_modules/@capacitor/ios ] || npm install --no-audit --no-fund
rm -rf www && cp -r "$SRC/www" www
sed -i "s#@VER@#$VER#" www/app.js
python3 - "$SRC/capacitor.config.json" "$BUNDLE" > capacitor.config.json <<'EOF'
import json, sys
c = json.load(open(sys.argv[1])); c["appId"] = sys.argv[2]
c["ios"] = {"backgroundColor": "#0d1117", "contentInset": "never", "limitsNavigationsToAppBoundDomains": False}
print(json.dumps(c, indent=2))
EOF
[ -d ios ] || npx cap add ios
npx cap sync ios

A=ios/App/App
cp "$SRC"/ios/native/*.swift ios/App/CapApp-SPM/Sources/CapApp-SPM/
cat > $A/CapacitorView.swift <<'EOF'
import SwiftUI
import Capacitor
import CapApp_SPM

// EmberChute: the stock Capacitor view with the Grill plugin registered.
public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController { EmberChuteViewController() }
    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
EOF
cat > $A/App.entitlements <<'PL'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.developer.networking.HotspotConfiguration</key><true/>
</dict></plist>
PL
python3 - ios/App/App.xcodeproj/project.pbxproj "$BUNDLE" <<'PY'
import re, sys
p, bid = sys.argv[1], sys.argv[2]; s = open(p).read()
def fix(m):
    b = m.group(0)
    if f"PRODUCT_BUNDLE_IDENTIFIER = {bid};" not in b or "CODE_SIGN_ENTITLEMENTS" in b: return b
    return b.replace(f"PRODUCT_BUNDLE_IDENTIFIER = {bid};", f"CODE_SIGN_ENTITLEMENTS = App/App.entitlements;\n\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = {bid};")
s2 = re.sub(r"buildSettings = \{.*?\n\t\t\t\};", fix, s, flags=re.S)
if s2 != s: open(p, "w").write(s2); print("hotspot entitlement set on", s2.count("App/App.entitlements"), "configs")
PY
python3 - $A/Info.plist <<'EOF'
import plistlib, sys
p = sys.argv[1]; d = plistlib.load(open(p, "rb"))
d.update({
  "CFBundleDisplayName": "EmberChute",
  "NSLocalNetworkUsageDescription": "EmberChute talks to your grill's controller on your home network (and on the grill's own hotspot during Grill rescue).",
  "NSBonjourServices": ["_http._tcp"],
  # the grill is plain http on the LAN, the grill's hotspot or a Tailscale address
  "NSAppTransportSecurity": {"NSAllowsArbitraryLoads": True, "NSAllowsLocalNetworking": True},
  "UIRequiredDeviceCapabilities": ["arm64"],
  "ITSAppUsesNonExemptEncryption": False,
  "UISupportedInterfaceOrientations": ["UIInterfaceOrientationPortrait"],
})
plistlib.dump(d, open(p, "wb"))
EOF
python3 - "$SRC/icon-src.png" $A/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png <<'EOF'
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert("RGBA"); bg = Image.new("RGB", im.size, (13, 17, 23)); bg.paste(im, (0, 0), im)
bg.resize((1024, 1024), Image.LANCZOS).save(sys.argv[2])     # App Store icons must have no transparency
EOF

# ---- to the Mac --------------------------------------------------------------------------------------------------------
ssh -o BatchMode=yes $MAC "mkdir -p $MDIR/node_modules/@capacitor"
rsync -a --delete -e "ssh -o BatchMode=yes" ios/ $MAC:$MDIR/ios/ --exclude build --exclude DerivedData
for p in ios; do rsync -a --delete -e "ssh -o BatchMode=yes" node_modules/@capacitor/$p/ $MAC:$MDIR/node_modules/@capacitor/$p/; done
BUILD=$(date +%y%j%H%M)
ssh -o BatchMode=yes $MAC "VER=$VER BUILD=$BUILD MDIR=$MDIR bash -s" <<'EOF'
set -euo pipefail
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
cd ~/$MDIR/ios/App && mkdir -p build
xcodebuild -project App.xcodeproj -scheme App -configuration Debug -destination 'generic/platform=iOS' -derivedDataPath build/dd \
  CODE_SIGNING_ALLOWED=NO MARKETING_VERSION=$VER CURRENT_PROJECT_VERSION=$BUILD build > build/check.log 2>&1 && rc=0 || rc=$?
grep -E 'error:|warning: .*GrillPlugin|BUILD (SUCCEEDED|FAILED)' build/check.log | sort -u | head -60 || tail -20 build/check.log
exit $rc
EOF
echo "iOS $VER (build $BUILD) compile-check done"
