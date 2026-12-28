'use strict';
/* Quality presets, real FPS meter, adaptive pixel ratio, Eco 30fps + idle.
   FPS is measured from real rAF intervals (never from clamped dt), so it can
   read below 20 on a slow device - the old meter could not. */
(function (root) {
  var H3D = root.H3D = root.H3D || {};
  var U = H3D.util;

  var Q = H3D.Quality = {
    mode: 'auto',          // auto | high | smooth | eco
    pixelCap: 1.5,
    fps: 60,               // EMA of real frame rate
    frameMs: 16.7,         // EMA of real frame interval
    lodScale: 1,           // terrain LOD distance multiplier (Auto may shrink)
    forceRender: true,
    _renderer: null,
    _lastAdapt: 0,
    _samples: [],

    init: function (renderer) {
      this._renderer = renderer;
      this._applyRatio();
    },
    setMode: function (mode) {
      this.mode = mode;
      if (mode === 'high') { this.pixelCap = 1.75; this.lodScale = 1; }
      else if (mode === 'smooth') { this.pixelCap = 1.0; this.lodScale = 0.85; }
      else if (mode === 'eco') { this.pixelCap = 0.85; this.lodScale = 0.7; }
      else { this.pixelCap = 1.5; this.lodScale = 1; } // auto starts here
      this._applyRatio();
      this.forceRender = true;
    },
    _applyRatio: function () {
      if (!this._renderer) return;
      var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      this._renderer.setPixelRatio(Math.min(dpr, this.pixelCap));
    },
    ratio: function () {
      var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      return Math.min(dpr, this.pixelCap);
    },
    /* Feed every rAF timestamp. Returns true when this frame should render.
       Eco caps at ~30fps; the caller adds idle throttling on top. */
    frame: function (now, lastRenderAt) {
      if (this._lastNow) {
        var interval = now - this._lastNow;
        if (interval > 0 && interval < 1000) {
          // EMA over real intervals; a 200ms frame reads as ~5fps, honestly.
          this.frameMs = this.frameMs * 0.92 + interval * 0.08;
          this.fps = 1000 / Math.max(this.frameMs, 0.01);
          if (this.mode === 'auto') this._samples.push(interval);
        }
      }
      this._lastNow = now;
      if (this.mode === 'auto' && now - this._lastAdapt > 2000 &&
          this._samples.length >= 30) {
        this._adapt(now);
      }
      if (this.mode === 'eco' && !this.forceRender &&
          now - lastRenderAt < 32) return false;
      return true;
    },
    _adapt: function (now) {
      this._lastAdapt = now;
      var s = this._samples; this._samples = [];
      s.sort(function (a, b) { return a - b; });
      // Median interval: robust against one-off hitches (chunk builds).
      var med = s[Math.floor(s.length / 2)];
      var fps = 1000 / Math.max(med, 0.01);
      if (fps < 42 && this.pixelCap > 0.75) {
        this.pixelCap = Math.max(0.75, this.pixelCap - 0.25);
        this._applyRatio();
      } else if (fps < 26 && this.lodScale > 0.65) {
        // Pixel ratio already at floor and still slow: pull LODs closer.
        this.lodScale = 0.65;
      } else if (fps > 57 && this.pixelCap < 1.5) {
        this.pixelCap = Math.min(1.5, this.pixelCap + 0.25);
        this._applyRatio();
      } else if (fps > 52 && this.lodScale < 1) {
        this.lodScale = 1;
      }
    },
    resetClock: function () { this._lastNow = 0; }
  };
  Q.util = U;
})(typeof window !== 'undefined' ? window : globalThis);
