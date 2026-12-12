
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.FreeFallAPI = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
    class FreeFallAPI {
        constructor(base_uri, requestTimeoutMs = 4000) {
            this.base_uri = base_uri;
            this.requestTimeoutMs = requestTimeoutMs;
            // EmberChute: API password, remembered in this browser.
            this.password = FreeFallAPI._storedPassword();
            this._asking = null;
        }

        static _storedPassword() {
            try { return (typeof localStorage !== "undefined" && localStorage.getItem("freefall_api_password")) || ""; }
            catch (e) { return ""; }
        }

        setPassword(password) {
            this.password = password || "";
            try {
                if (typeof localStorage !== "undefined") {
                    if (this.password) localStorage.setItem("freefall_api_password", this.password);
                    else localStorage.removeItem("freefall_api_password");
                }
            } catch (e) { /* private mode: keep it for this page only */ }
        }

        // `Authorization` header value for requests made outside _request (OTA upload).
        authHeader() { return this.password ? `Bearer ${this.password}` : null; }

        // One prompt at a time, however many requests were refused together.
        _askPassword(wrong) {
            if (typeof window === "undefined" || typeof window.prompt !== "function") return Promise.resolve(null);
            if (!this._asking) {
                this._asking = new Promise((resolve) => {
                    const answer = window.prompt(wrong ? "Wrong grill password. Try again:" : "This grill needs its API password:");
                    resolve(answer);
                }).finally(() => { setTimeout(() => { this._asking = null; }, 0); });
            }
            return this._asking;
        }

        async _request(path, options) {
            // Bound how long a stalled request can hold open one of the
            // device's few HTTP connection slots - an aborted request closes
            // the underlying socket immediately instead of leaving it to
            // linger until the device's own (much longer) socket timeout.
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
            try {
                const send = () => {
                    const headers = { ...((options && options.headers) || {}) };
                    if (this.password) headers.Authorization = `Bearer ${this.password}`;
                    return fetch(`${this.base_uri}${path}`, { ...options, headers, signal: controller.signal });
                };
                let response = await send();
                if (response.status === 401) {
                    const answer = await this._askPassword(!!this.password);
                    if (answer) {
                        this.setPassword(answer);
                        response = await send();
                    }
                }
                if (!response.ok) {
                    const detail = (await response.text().catch(() => "")).trim();
                    throw new Error(detail ? `${detail} (HTTP ${response.status})` : `HTTP error! status: ${response.status}`);
                }
                return response;
            } finally {
                clearTimeout(timeout);
            }
        }

        async _get(path) {
            return (await this._request(path)).json();
        }

        _post(path, body) {
            return this._request(path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
        }

        getStatus()  { return this._get('/status'); }
        getHistory(seconds) { return this._get(seconds != null ? `/history?seconds=${seconds}` : '/history'); }
        getControl() { return this._get('/control'); }
        getConfig()  { return this._get('/config'); }
        getWifiScan() { return this._get('/wifi_scan'); }

        setControl(controlData) { return this._post('/control', controlData); }
        setConfig(configData)   { return this._post('/config', configData); }

        reboot() { return this._request('/reboot', { method: 'POST' }); }
    }

    return FreeFallAPI;
});
