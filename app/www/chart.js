/* FreeFall app — lightweight time chart (canvas). 2026-12-11
   TChart(canvas, tipEl).draw({ t: [ms...], series: [{ key, label, color, data: [...], dash, axis: 'temp'|'pct', area }],
                                 t0, t1, fmt: v => '225°' }) */
(function () {
  function TChart(canvas, tip) {
    this.c = canvas; this.tip = tip; this.opt = null; this.hover = null;
    const move = (e) => {
      const r = this.c.getBoundingClientRect();
      const x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
      this.hover = x; this.draw(this.opt);
    };
    const leave = () => { this.hover = null; this.draw(this.opt); };
    canvas.addEventListener('pointerdown', move);
    canvas.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.buttons) move(e); });
    canvas.addEventListener('pointerup', () => setTimeout(leave, 1600));
    canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') leave(); });
    canvas.addEventListener('touchmove', move, { passive: true });
  }

  TChart.prototype.draw = function (o) {
    if (!o) return;
    this.opt = o;
    const c = this.c, dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    if (!W || !H) return;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const css = getComputedStyle(document.documentElement);
    const LINE = css.getPropertyValue('--line').trim() || '#2a2f35';
    const MUTED = css.getPropertyValue('--muted').trim() || '#9097a0';
    const pad = { l: 38, r: 10, t: 8, b: 22 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
    const t0 = o.t0, t1 = o.t1, T = o.t;
    // temp range
    let lo = Infinity, hi = -Infinity;
    for (const s of o.series) {
      if (s.axis === 'pct') continue;
      for (let i = 0; i < T.length; i++) { if (T[i] < t0) continue; const v = s.data[i]; if (v == null) continue; if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    if (!isFinite(lo)) { lo = 0; hi = 300; }
    const span = Math.max(hi - lo, 40);
    const step = niceStep(span / 4);
    lo = Math.floor((lo - span * 0.05) / step) * step; hi = Math.ceil((hi + span * 0.05) / step) * step;
    const X = (t) => pad.l + (t - t0) / (t1 - t0) * pw;
    const Y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * ph;
    const YP = (v) => pad.t + (1 - v / 100) * ph;

    // grid + y labels
    g.font = '11px system-ui, Roboto, sans-serif'; g.fillStyle = MUTED; g.textAlign = 'right'; g.textBaseline = 'middle';
    g.strokeStyle = LINE; g.lineWidth = 1;
    for (let v = lo; v <= hi + 1e-6; v += step) {
      const y = Math.round(Y(v)) + .5;
      g.beginPath(); g.moveTo(pad.l, y); g.lineTo(W - pad.r, y); g.stroke();
      g.fillText(Math.round(v) + '°', pad.l - 6, y);
    }
    // x labels
    g.textAlign = 'center'; g.textBaseline = 'top';
    const tStep = timeStep(t1 - t0);
    for (let t = Math.ceil(t0 / tStep) * tStep; t <= t1; t += tStep) {
      const x = X(t);
      if (x < pad.l + 14 || x > W - pad.r - 14) continue;
      g.fillText(hm(t), x, H - pad.b + 6);
    }
    if (!T.length) {
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('No data yet', pad.l + pw / 2, pad.t + ph / 2);
      return;
    }
    g.save(); g.beginPath(); g.rect(pad.l, pad.t, pw, ph); g.clip();
    for (const s of o.series) {
      const yf = s.axis === 'pct' ? YP : Y;
      if (s.area) {
        g.beginPath(); let open = false, lastX = 0;
        for (let i = 0; i < T.length; i++) {
          const v = s.data[i]; if (v == null || T[i] < t0 - 60000) continue;
          const x = X(T[i]), y = yf(v);
          if (!open) { g.moveTo(x, pad.t + ph); g.lineTo(x, y); open = true; } else g.lineTo(x, y);
          lastX = x;
        }
        if (open) { g.lineTo(lastX, pad.t + ph); g.closePath(); g.fillStyle = s.color; g.fill(); }
        continue;
      }
      g.beginPath(); g.strokeStyle = s.color; g.lineWidth = s.width || 2; g.setLineDash(s.dash ? [5, 4] : []);
      let pen = false, lastT = 0;
      for (let i = 0; i < T.length; i++) {
        const v = s.data[i];
        if (v == null || T[i] < t0 - 60000) { pen = false; continue; }
        const x = X(T[i]), y = yf(v);
        if (!pen || T[i] - lastT > 5 * 60000) { g.moveTo(x, y); pen = true; } else g.lineTo(x, y);
        lastT = T[i];
      }
      g.stroke();
    }
    g.setLineDash([]);
    g.restore();

    // hover
    if (this.hover != null && this.tip) {
      const tx = t0 + (this.hover - pad.l) / pw * (t1 - t0);
      let bi = -1, bd = Infinity;
      for (let i = 0; i < T.length; i++) { const d = Math.abs(T[i] - tx); if (d < bd) { bd = d; bi = i; } }
      if (bi >= 0 && T[bi] >= t0) {
        const x = X(T[bi]);
        g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x + .5, pad.t); g.lineTo(x + .5, pad.t + ph); g.stroke();
        let html = '<b>' + hm(T[bi], true) + '</b>';
        for (const s of o.series) {
          const v = s.data[bi]; if (v == null || s.noTip) continue;
          if (s.axis !== 'pct') { g.fillStyle = s.color; g.beginPath(); g.arc(x, Y(v), 3.5, 0, 7); g.fill(); }
          html += '<br><i style="background:' + (s.tipColor || s.color) + '"></i>' + s.label + ' <b>' + (s.axis === 'pct' ? Math.round(v) + '%' : o.fmt(v)) + '</b>';
        }
        this.tip.innerHTML = html;
        this.tip.classList.remove('hidden');
        const tw = this.tip.offsetWidth;
        this.tip.style.left = Math.max(0, Math.min(W - tw, x < W / 2 ? x + 12 : x - tw - 12)) + 'px';
      }
    } else if (this.tip) this.tip.classList.add('hidden');
  };

  function niceStep(raw) {
    const p = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }
  function timeStep(ms) {
    const m = 60000, opts = [5 * m, 10 * m, 15 * m, 30 * m, 60 * m, 120 * m, 180 * m, 240 * m, 360 * m];
    for (const s of opts) if (ms / s <= 5) return s;
    return 720 * m;
  }
  function hm(t, full) {
    const d = new Date(t); let h = d.getHours(); const ap = h >= 12 ? 'p' : 'a'; h = h % 12 || 12;
    return h + ':' + String(d.getMinutes()).padStart(2, '0') + (full ? (ap === 'p' ? ' PM' : ' AM') : ap);
  }
  window.TChart = TChart;
})();
