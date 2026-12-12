#!/usr/bin/env python3
"""Mock FreeFall 800 grill for testing the EmberChute app without touching a real grill.

Implements the FreeFall 0.3.2 HTTP API the app uses (doc/api.md in the firmware source):
  GET /api/status, GET/POST /api/control, GET /api/config, GET /api/history[?seconds=N]
with the firmware's own validation rules (power off rejects setpoints/timer, 32-800 F range, timer <= 99:59).
A crude thermal model: the pit chases the setpoint (fan % from a P controller), probes creep toward the pit.

Usage: python3 mockgrill.py [port] [speed] [model] [version] [emberchute]
  speed = simulated seconds per real second (default 1)
  emberchute = 1 to act like EmberChute firmware (API password + backup hotspot settings); MOCK_API_PW=<pw> starts it locked
Sends CORS headers so the app can also be opened in a desktop browser from another port.
"""
import json, random, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8780
SPEED = float(sys.argv[2]) if len(sys.argv) > 2 else 1.0
MODEL = sys.argv[3] if len(sys.argv) > 3 else "gravity_800"     # gravity_560 / 800 / 1150 / xt
VERSION = sys.argv[4] if len(sys.argv) > 4 else "0.3.2"         # pretend firmware version
VER = tuple(int(x) for x in VERSION.split("."))
HAS_PAUSE = VER >= (0, 3, 0)        # fan_pause arrived in 0.3.0
HAS_MODEL = VER >= (0, 2, 0)        # hw_model arrived with multi-model support
import os, hmac
EMBERCHUTE = len(sys.argv) > 5 and sys.argv[5] == "1"   # EmberChute firmware: optional API password
API_PW = os.environ.get("MOCK_API_PW", "") if EMBERCHUTE else ""
FB = {"on": True, "pw": ""}                          # EmberChute firmware: backup hotspot settings
# settings the grill keeps itself (GET/POST /api/config), firmware defaults
CFG = {"gain_p": 5.0, "gain_i": 0.5, "gain_d": 1.0, "integral_limit": 100.0, "ff_gain": 0.01685, "ff_offset": 2.4908,
       "feedback_thermocouple": True, "feedback_probe": [False] * 4, "feedback_combine": "average",
       "lid_switch_enable": True, "display_auto_cycle": True}
F2C = lambda f: (f - 32) / 1.8
MIN_C, MAX_C = F2C(32), F2C(800)
MAX_TIMER = 99 * 3600 + 59 * 60

lock = threading.Lock()
S = {"current_temp_c": 8.0, "set_temp_c": None, "timer_end": None, "timer_duration_s": None,
     "probe_temp_c": [None, None, None, None], "probe_set_temp_c": [None, None, None, None],
     "probe_name": [None, None, None, None], "fan_speed_pct": 0, "fan_pause": False,
     "power_on": False, "lid_open": False, "temp_unit_f": True}
probe_in = [True, True, False, False]          # probes 1-2 plugged in
probe_c = [5.0, 5.0, None, None]
history = []                                   # (sim_time, sample)
sim_t = 0.0


def sample():
    return {"current_temp_c": S["current_temp_c"], "probe_temp_c": list(S["probe_temp_c"]),
            "set_temp_c": S["set_temp_c"], "probe_set_temp_c": list(S["probe_set_temp_c"]),
            "fan_speed_pct": S["fan_speed_pct"]}


def tick():
    global sim_t
    last_hist = -999
    while True:
        time.sleep(1)
        with lock:
            dt = SPEED
            sim_t += dt
            pit = S["current_temp_c"]
            if S["power_on"] and S["set_temp_c"] is not None and not S["fan_pause"]:
                err = S["set_temp_c"] - pit
                fan = max(0, min(100, int(err * 4 + 12)))
            else:
                fan = 0
            S["fan_speed_pct"] = fan
            heat = fan * 0.012 * dt if S["power_on"] else 0
            loss = (pit - 8) * (0.004 if not S["lid_open"] else 0.03) * dt
            pit = pit + heat - loss + random.uniform(-0.3, 0.3)
            S["current_temp_c"] = pit
            for i in range(4):
                if probe_in[i]:
                    probe_c[i] += (pit - probe_c[i]) * 0.0009 * dt * (1 if i == 0 else 1.6)
                    S["probe_temp_c"][i] = round(probe_c[i], 2)
                else:
                    S["probe_temp_c"][i] = None
            if sim_t - last_hist >= 30:
                history.append((sim_t, sample()))
                del history[:-760]
                last_hist = sim_t


def status():
    st = {k: v for k, v in S.items() if k != "timer_end"}
    st["thermocouple_temp_c"] = S["current_temp_c"]
    st["timer_remaining_s"] = max(0, int(S["timer_end"] - sim_t)) if S["timer_end"] is not None else None
    if not HAS_PAUSE:
        st.pop("fan_pause", None); st.pop("thermocouple_temp_c", None)
    return st


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body, ctype="application/json"):
        b = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "content-type, authorization")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_OPTIONS(self):
        self.send(204, "")

    def locked(self):
        """EmberChute firmware: /api/* needs Authorization: Bearer <pw> once a password is set."""
        if not API_PW or not self.path.startswith("/api/"):
            return False
        got = self.headers.get("Authorization") or ""
        if got.startswith("Bearer ") and hmac.compare_digest(got[7:].encode(), API_PW.encode()):
            return False
        time.sleep(0.4)
        self.send(401, "Grill password required", "text/plain")
        return True

    def do_GET(self):
        u = urlparse(self.path)
        if self.locked():
            return
        with lock:
            if u.path == "/api/status":
                return self.send(200, json.dumps(status()))
            if u.path == "/api/control":
                return self.send(200, json.dumps({"power_on": S["power_on"], "set_temp_c": S["set_temp_c"],
                                                  "timer_duration_s": S["timer_duration_s"],
                                                  "probe_set_temp_c": S["probe_set_temp_c"],
                                                  "probe_name": S["probe_name"], "fan_pause": S["fan_pause"]}))
            if u.path == "/api/config":
                cfg = {"version": VERSION + "-mock", "hw_model": MODEL,
                       "mac_address": "E8:31:CD:00:00:01", "mdns_hostname": "freefall" + MODEL.split("_")[1],
                       "temp_unit_f": S["temp_unit_f"], **CFG,
                       "wifi_config": {"station_mode": True, "ssid": "mock"}}
                if not HAS_MODEL:
                    del cfg["hw_model"]
                if EMBERCHUTE:
                    cfg["api_password_set"] = bool(API_PW)
                    cfg["fallback_ap"] = FB["on"]
                    cfg["fallback_ap_password_set"] = bool(FB["pw"])
                    cfg["build_branch"] = "main"
                return self.send(200, json.dumps(cfg))
            if u.path == "/api/history":
                q = parse_qs(u.query)
                lim = int(q["seconds"][0]) if "seconds" in q else None
                out = []
                for t, smp in reversed(history):
                    age = int(sim_t - t)
                    if lim is not None and age > lim:
                        break
                    out.append(dict(smp, age=age))
                return self.send(200, json.dumps(out))
        self.send(404, "not found", "text/plain")

    def do_POST(self):
        u = urlparse(self.path)
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n)
        if self.locked():
            return
        if u.path == "/api/config":
            global API_PW
            try:
                c = json.loads(raw or b"{}")
            except ValueError:
                return self.send(400, "Invalid JSON", "text/plain")
            if not (c.get("feedback_thermocouple", True) or any(c.get("feedback_probe", []))):
                return self.send(400, "At least one temperature feedback source must be selected", "text/plain")
            if c.get("integral_limit", 0) < 0:
                return self.send(400, "integral_limit must not be negative", "text/plain")
            CFG.update({k: c[k] for k in CFG if c.get(k) is not None})
            S["temp_unit_f"] = bool(c.get("temp_unit_f", S["temp_unit_f"]))
            if not EMBERCHUTE:
                return self.send(200, "", "text/plain")
            if "api_password" in c:
                pw = c["api_password"] or ""
                if pw and not (8 <= len(pw) <= 63 and all(0x21 <= ord(ch) <= 0x7e for ch in pw)):
                    return self.send(400, "Invalid API password", "text/plain")
                API_PW = pw
                print("mock: API password " + ("set" if pw else "turned off"), flush=True)
            if c.get("fallback_ap") is not None:
                FB["on"] = bool(c["fallback_ap"])
                print("mock: backup hotspot " + ("on" if FB["on"] else "off"), flush=True)
            if "fallback_ap_password" in c:
                pw = c["fallback_ap_password"] or ""
                if pw and not 8 <= len(pw) <= 63:
                    return self.send(400, "Invalid backup hotspot password", "text/plain")
                FB["pw"] = pw
                print("mock: hotspot password " + ("set" if pw else "back to default"), flush=True)
            return self.send(200, "", "text/plain")
        if u.path == "/api/test/lid":          # mock-only helper
            with lock:
                S["lid_open"] = not S["lid_open"]
            return self.send(200, "{}")
        if u.path != "/api/control":
            return self.send(404, "not found", "text/plain")
        try:
            c = json.loads(raw or b"{}")
        except ValueError:
            return self.send(400, "Invalid JSON", "text/plain")
        with lock:
            power_after = S["power_on"] if "power_on" not in c else bool(c["power_on"])
            psets = c.get("probe_set_temp_c") or {}
            if not power_after and (c.get("set_temp_c") is not None or c.get("timer_duration_s") is not None
                                    or any(v is not None for v in psets.values())):
                return self.send(400, "Power is off, temperature and timer not set.", "text/plain")
            if c.get("timer_duration_s") is not None and c["timer_duration_s"] > MAX_TIMER:
                return self.send(400, "Timer too long", "text/plain")
            temps = [c.get("set_temp_c")] + list(psets.values())
            if any(t is not None and not (MIN_C <= t <= MAX_C) for t in temps):
                return self.send(400, "Set temperature out of range, must be between 0C and 800F", "text/plain")
            if "power_on" in c:
                S["power_on"] = power_after
                if not power_after:
                    S["set_temp_c"] = None; S["timer_end"] = None; S["timer_duration_s"] = None
            if "set_temp_c" in c:
                S["set_temp_c"] = c["set_temp_c"]
            if "timer_duration_s" in c:
                d = c["timer_duration_s"]
                S["timer_duration_s"] = d
                S["timer_end"] = sim_t + d if d is not None else None
            for k, v in psets.items():
                S["probe_set_temp_c"][int(k)] = v
            for k, v in (c.get("probe_name") or {}).items():
                S["probe_name"][int(k)] = v
            if "fan_pause" in c:
                S["fan_pause"] = bool(c["fan_pause"])
        self.send(200, "OK", "text/plain")


if __name__ == "__main__":
    threading.Thread(target=tick, daemon=True).start()
    print(f"mock grill on :{PORT} speed x{SPEED}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()
