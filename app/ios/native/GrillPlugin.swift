import Foundation
import UIKit
import Capacitor
import NetworkExtension
import UserNotifications

/// window.Capacitor.Plugins.Grill on iPhone (EmberChute, 2026-12-12): the same calls as the Android GrillPlugin.
///  startWatch / stopWatch: log a cook and raise alerts (CookWatcher). iOS pauses apps in the background, so this runs
///    while EmberChute is open; the screen stays on during a cook, and the grill's own 12 h history fills any gap.
///  readSamples / deleteSamples, writeFile / readFile / deleteFile: app-private files (Application Support/cooks).
///  share: the iOS share sheet (CSV export).
///  joinHotspot / leaveHotspot / hotspotHttp: Grill rescue. iOS joins the grill's backup hotspot (NEHotspotConfiguration,
///    asks the user first) and keeps local traffic on it even though it has no internet.
@objc(GrillPlugin)
public class GrillPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GrillPlugin"
    public let jsName = "Grill"
    public let pluginMethods: [CAPPluginMethod] = [
        "startWatch", "stopWatch", "readSamples", "deleteSamples", "writeFile", "readFile", "deleteFile", "share",
        "joinHotspot", "leaveHotspot", "hotspotHttp",
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    static func cookDir() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let d = base.appendingPathComponent("cooks", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    static func safe(_ n: String?) -> String? {
        guard let n = n, n.range(of: "^[A-Za-z0-9._-]{1,80}$", options: .regularExpression) != nil, !n.contains("..") else { return nil }
        return n
    }

    // MARK: cook watch
    @objc func startWatch(_ call: CAPPluginCall) {
        guard let id = Self.safe(call.getString("id")), let host = call.getString("host"), !host.isEmpty else { call.reject("bad id/host"); return }
        let s: [String: Any] = [
            "host": host, "pw": call.getString("password") ?? "", "id": id, "title": call.getString("title") ?? "Cook",
            "unitF": call.getBool("unitF") ?? true, "probe": call.getBool("probe") ?? true, "almost": call.getBool("almost") ?? true,
            "almostC": call.getDouble("almostC") ?? 5.5, "pit": call.getBool("pit") ?? true, "pitDevC": call.getDouble("pitDevC") ?? 14,
            "timer": call.getBool("timer") ?? true, "lost": call.getBool("lost") ?? true,
        ]
        DispatchQueue.main.async { CookWatcher.shared.start(s); call.resolve() }
    }

    @objc func stopWatch(_ call: CAPPluginCall) {
        DispatchQueue.main.async { CookWatcher.shared.stop(); call.resolve() }
    }

    @objc func readSamples(_ call: CAPPluginCall) {
        guard let id = Self.safe(call.getString("id")) else { call.reject("bad id"); return }
        readInto(call, Self.cookDir().appendingPathComponent(id + ".jsonl"))
    }

    @objc func deleteSamples(_ call: CAPPluginCall) {
        if let id = Self.safe(call.getString("id")) { try? FileManager.default.removeItem(at: Self.cookDir().appendingPathComponent(id + ".jsonl")) }
        call.resolve()
    }

    @objc func writeFile(_ call: CAPPluginCall) {
        guard let n = Self.safe(call.getString("name")) else { call.reject("bad name"); return }
        do { try (call.getString("text") ?? "").write(to: Self.cookDir().appendingPathComponent(n), atomically: true, encoding: .utf8); call.resolve() }
        catch { call.reject(error.localizedDescription) }
    }

    @objc func readFile(_ call: CAPPluginCall) {
        guard let n = Self.safe(call.getString("name")) else { call.reject("bad name"); return }
        readInto(call, Self.cookDir().appendingPathComponent(n))
    }

    @objc func deleteFile(_ call: CAPPluginCall) {
        if let n = Self.safe(call.getString("name")) { try? FileManager.default.removeItem(at: Self.cookDir().appendingPathComponent(n)) }
        call.resolve()
    }

    private func readInto(_ call: CAPPluginCall, _ u: URL) {
        call.resolve(["text": (try? String(contentsOf: u, encoding: .utf8)) ?? ""])
    }

    @objc func share(_ call: CAPPluginCall) {
        guard let n = Self.safe(call.getString("name")) else { call.reject("bad name"); return }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("exports", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let f = dir.appendingPathComponent(n)
        do { try (call.getString("text") ?? "").write(to: f, atomically: true, encoding: .utf8) } catch { call.reject(error.localizedDescription); return }
        DispatchQueue.main.async {
            guard let vc = self.bridge?.viewController else { call.reject("no view"); return }
            let a = UIActivityViewController(activityItems: [f], applicationActivities: nil)
            a.popoverPresentationController?.sourceView = vc.view
            a.popoverPresentationController?.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.maxY - 40, width: 1, height: 1)
            vc.present(a, animated: true)
            call.resolve()
        }
    }

    // MARK: grill rescue
    private var hotspotPrefix: String?

    @objc func joinHotspot(_ call: CAPPluginCall) {
        let prefix = call.getString("prefix") ?? "freefall_", pw = call.getString("password") ?? ""
        guard (8...63).contains(pw.count) else { call.reject("The hotspot password is 8 to 63 characters"); return }
        let cfg = NEHotspotConfiguration(ssidPrefix: prefix, passphrase: pw, isWEP: false)
        cfg.joinOnce = true
        NEHotspotConfigurationManager.shared.apply(cfg) { err in
            if let e = err as NSError?, !(e.domain == NEHotspotConfigurationErrorDomain && e.code == NEHotspotConfigurationError.alreadyAssociated.rawValue) {
                call.reject(e.code == NEHotspotConfigurationError.userDenied.rawValue ? "Cancelled" : e.localizedDescription); return
            }
            self.hotspotPrefix = prefix
            call.resolve()
        }
    }

    @objc func leaveHotspot(_ call: CAPPluginCall) {
        if let p = hotspotPrefix {
            NEHotspotConfigurationManager.shared.getConfiguredSSIDs { ssids in
                for s in ssids where s.hasPrefix(p) { NEHotspotConfigurationManager.shared.removeConfiguration(forSSID: s) }
            }
        }
        hotspotPrefix = nil
        call.resolve()
    }

    @objc func hotspotHttp(_ call: CAPPluginCall) {
        guard let u = URL(string: call.getString("url") ?? "") else { call.reject("bad url"); return }
        let to = Double(call.getInt("timeout") ?? 6000) / 1000
        var r = URLRequest(url: u, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: to + 4)
        r.httpMethod = call.getString("method") ?? "GET"
        for (k, v) in call.getObject("headers") ?? [:] { if let v = v as? String { r.setValue(v, forHTTPHeaderField: k) } }
        if let b = call.getString("body") { r.httpBody = b.data(using: .utf8) }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = to + 4
        cfg.waitsForConnectivity = false
        URLSession(configuration: cfg).dataTask(with: r) { data, resp, err in
            if let err = err { call.reject((err as NSError).localizedDescription); return }
            call.resolve(["status": (resp as? HTTPURLResponse)?.statusCode ?? 0, "data": String(data: data ?? Data(), encoding: .utf8) ?? ""])
        }.resume()
    }
}

/// The cook recorder + alerts (the Android GrillService's loop): every 15 s GET /api/status, append a sample to
/// cooks/<id>.jsonl, raise alerts once each until their condition clears (kept in UserDefaults across launches).
final class CookWatcher: NSObject, UNUserNotificationCenterDelegate {
    static let shared = CookWatcher()
    private let key = "grill_watch"
    private var timer: Timer?
    private var lastOk = Date()
    private var pitReached = false
    private var prevTimer: Int?
    private var busy = false

    private var prefs: [String: Any] {
        get { UserDefaults.standard.dictionary(forKey: key) ?? [:] }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    func resumeIfNeeded() { if prefs["on"] as? Bool == true && timer == nil { schedule() } }

    func start(_ s: [String: Any]) {
        var p = prefs
        if (p["id"] as? String) != (s["id"] as? String) { p["fired"] = "" }   // new cook: forget alerts already sent
        for (k, v) in s { p[k] = v }
        p["on"] = true
        prefs = p
        let c = UNUserNotificationCenter.current()
        c.delegate = self
        c.requestAuthorization(options: [.alert, .sound]) { _, _ in }
        lastOk = Date(); pitReached = false; prevTimer = nil
        schedule()
    }

    func stop() {
        var p = prefs; p["on"] = false; prefs = p
        timer?.invalidate(); timer = nil
        UIApplication.shared.isIdleTimerDisabled = false
    }

    private func schedule() {
        timer?.invalidate()
        UIApplication.shared.isIdleTimerDisabled = true      // keep the screen on (and the app running) during a cook
        UNUserNotificationCenter.current().delegate = self
        timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in self?.tick() }
        tick()
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }

    private func tick() {
        let p = prefs
        guard p["on"] as? Bool == true, !busy, let host = p["host"] as? String else { return }
        busy = true
        let base = host.hasPrefix("http") ? host : "http://" + host
        guard let u = URL(string: base + "/api/status") else { busy = false; return }
        var r = URLRequest(url: u, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        if let pw = p["pw"] as? String, !pw.isEmpty { r.setValue("Bearer " + pw, forHTTPHeaderField: "Authorization") }
        URLSession.shared.dataTask(with: r) { data, resp, err in
            DispatchQueue.main.async {
                self.busy = false
                let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                if code == 401 {
                    if p["lost"] as? Bool ?? true { self.fire("locked", "Grill password needed", "Enter the grill password in EmberChute to keep logging \(p["title"] as? String ?? "the cook").") }
                    return
                }
                guard err == nil, code == 200, let d = data, let s = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else {
                    let gone = Date().timeIntervalSince(self.lastOk)
                    if gone > 300, p["lost"] as? Bool ?? true {
                        self.fire("lost", "Lost contact with the grill", "No answer from \(host) for \(Int(gone / 60)) minutes. Logging resumes when it's back; the grill keeps its own 12 h history.")
                    }
                    return
                }
                self.lastOk = Date()
                self.clear("lost"); self.clear("locked")
                self.handle(s, p)
            }
        }.resume()
    }

    private func num(_ v: Any?) -> Double? { (v is NSNull) ? nil : (v as? NSNumber)?.doubleValue }
    private func fmt(_ c: Double, _ F: Bool) -> String { "\(Int((F ? c * 1.8 + 32 : c).rounded()))°" }

    private func handle(_ s: [String: Any], _ p: [String: Any]) {
        let F = p["unitF"] as? Bool ?? true, title = p["title"] as? String ?? "Cook"
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        // ---- log
        let row: [String: Any] = ["t": now, "pit": s["current_temp_c"] ?? NSNull(), "set": s["set_temp_c"] ?? NSNull(),
                                  "fan": s["fan_speed_pct"] ?? NSNull(), "p": s["probe_temp_c"] ?? NSNull(), "ps": s["probe_set_temp_c"] ?? NSNull(),
                                  "lid": s["lid_open"] as? Bool ?? false, "on": s["power_on"] as? Bool ?? false]
        if let id = GrillPlugin.safe(p["id"] as? String), let line = try? JSONSerialization.data(withJSONObject: row) {
            let f = GrillPlugin.cookDir().appendingPathComponent(id + ".jsonl")
            if !FileManager.default.fileExists(atPath: f.path) { FileManager.default.createFile(atPath: f.path, contents: nil) }
            if let h = try? FileHandle(forWritingTo: f) { h.seekToEndOfFile(); h.write(line); h.write(Data([10])); try? h.close() }
        }
        // ---- alerts
        let pt = s["probe_temp_c"] as? [Any] ?? [], pts = s["probe_set_temp_c"] as? [Any] ?? [], pn = s["probe_name"] as? [Any] ?? []
        let almostC = p["almostC"] as? Double ?? 5.5
        for i in 0..<4 {
            let t = i < pt.count ? num(pt[i]) : nil, g = i < pts.count ? num(pts[i]) : nil
            let name = (i < pn.count ? pn[i] as? String : nil) ?? "Probe \(i + 1)"
            guard let t = t, let g = g else { continue }
            let k = "p\(i)@\(Int(g.rounded()))"
            if p["probe"] as? Bool ?? true, t >= g { fire(k + "done", "\(name) is done", "\(name) hit \(fmt(t, F)) (target \(fmt(g, F)))") }
            else if p["almost"] as? Bool ?? true, t >= g - almostC, t < g { fire(k + "almost", "\(name) is almost done", "\(fmt(t, F)) of \(fmt(g, F))") }
            if t < g - almostC - 3 { clear(k + "done"); clear(k + "almost") }
        }
        let on = s["power_on"] as? Bool ?? false
        if on, let pit = num(s["current_temp_c"]), let set = num(s["set_temp_c"]) {
            let dev = p["pitDevC"] as? Double ?? 14
            if abs(pit - set) < dev * 0.5 { pitReached = true }
            if p["pit"] as? Bool ?? true, pitReached {
                if pit < set - dev {
                    let fan = (s["fan_speed_pct"] as? NSNumber)?.intValue ?? 0
                    fire("pitlow", fan >= 90 ? "Fire may be going out" : "Pit is running cold",
                         "Pit \(fmt(pit, F)), target \(fmt(set, F))" + (fan >= 90 ? ". Fan is at \(fan)%: check the hopper and fire." : ""))
                } else if pit > set + dev {
                    fire("pithigh", "Pit is running hot", "Pit \(fmt(pit, F)), target \(fmt(set, F))" + ((s["lid_open"] as? Bool ?? false) ? " (lid open)" : ""))
                } else if abs(pit - set) < dev * 0.6 { clear("pitlow"); clear("pithigh") }
            }
        } else { pitReached = false }
        let tr = (s["timer_remaining_s"] as? NSNumber)?.intValue
        if p["timer"] as? Bool ?? true, let prev = prevTimer, prev > 0, tr == 0 { fire("timer\(now / 60000)", "Timer finished", title) }
        prevTimer = tr
    }

    private func fire(_ key: String, _ title: String, _ text: String) {
        var p = prefs
        let fired = (p["fired"] as? String ?? "").split(separator: ",").map(String.init)
        if fired.contains(key) { return }
        p["fired"] = (fired + [key]).joined(separator: ","); prefs = p
        let c = UNMutableNotificationContent(); c.title = title; c.body = text; c.sound = .default
        if #available(iOS 15.0, *) { c.interruptionLevel = .timeSensitive }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: key, content: c, trigger: nil))
    }

    private func clear(_ key: String) {
        var p = prefs
        let fired = (p["fired"] as? String ?? "").split(separator: ",").map(String.init)
        guard fired.contains(key) else { return }
        p["fired"] = fired.filter { $0 != key }.joined(separator: ","); prefs = p
    }
}

/// The stock Capacitor view controller with the Grill plugin registered (it lives in CapApp-SPM, not a Capacitor package).
public class EmberChuteViewController: CAPBridgeViewController {
    override public func capacitorDidLoad() {
        bridge?.registerPluginInstance(GrillPlugin())
        CookWatcher.shared.resumeIfNeeded()
    }
}
