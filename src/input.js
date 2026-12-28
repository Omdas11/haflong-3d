'use strict';
/* One input layer: keyboard + mouse (pointer lock in FPV) + touch
   (joystick, drag look, pinch zoom, buttons). Held keys are cleared on
   window blur / tab hide so nothing sticks. Orbit gestures are forwarded
   to H3D.App hooks; FPV look writes Player tyaw/tpitch directly. */
(function (root) {
  var H3D = root.H3D = root.H3D || {};
  var U = H3D.util;

  var Input = H3D.Input = {
    keys: {},
    joy: { x: 0, y: 0 },
    jumpHeld: false, downHeld: false,

    init: function (canvas) {
      var self = this;
      var App = function () { return H3D.App; };

      const fingers=new Map();
      const pad=document.getElementById('dpad');
      function direction() {
        const down=new Set(fingers.values());
        pad.querySelectorAll('button').forEach(b=>b.classList.toggle('held',down.has(b.dataset.dir)));
        self.padX=Number(down.has('right'))-Number(down.has('left'));
        self.padY=Number(down.has('up'))-Number(down.has('down'));
      }
      function clearAll() {
        fingers.clear(); direction();
        self.keys = {};
        self.joy.x = 0; self.joy.y = 0;
        self.jumpHeld = false; self.downHeld = false;
        var knob = document.getElementById('joyKnob');
        if (knob) knob.style.transform = 'translate(-50%,-50%)';
        if (H3D.Quality) H3D.Quality.forceRender = true;
      }
      this.clearAll = clearAll;
      function setControl(mode) {
        clearAll();
        document.body.classList.toggle('arrows',mode==='arrows');
        document.querySelectorAll('[data-pad]').forEach(b=>{
          b.classList.toggle('on',b.dataset.pad===mode);
          b.setAttribute('aria-pressed',b.dataset.pad===mode);
        });
        try { localStorage.setItem('haflong.controls',mode); } catch {}
      }
      let saved;
      try { saved=localStorage.getItem('haflong.controls'); } catch {}
      setControl(saved==='arrows'?'arrows':'stick');
      document.querySelectorAll('[data-pad]').forEach(b=>b.onclick=()=>setControl(b.dataset.pad));
      pad.onpointerdown=e=>{
        if(!e.target.dataset.dir) return;
        e.preventDefault(); pad.setPointerCapture(e.pointerId);
        fingers.set(e.pointerId,e.target.dataset.dir); direction();
      };
      pad.onpointermove=e=>{
        if(!fingers.has(e.pointerId)) return;
        const button=document.elementFromPoint(e.clientX,e.clientY);
        fingers.set(e.pointerId,button?.dataset.dir); direction();
      };
      pad.onpointercancel=pad.onlostpointercapture=pad.onpointerup=e=>{
        fingers.delete(e.pointerId); direction();
      };
      window.addEventListener('blur', clearAll);
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) clearAll();
        if (H3D.Quality) H3D.Quality.resetClock();
      });

      window.addEventListener('keydown', function (e) {
        var k = e.key.toLowerCase();
        if (H3D.UI.mapOpen()) {
          if (!e.repeat && (k==='m' || k==='escape')) H3D.UI.closeMap();
          return;
        }
        self.keys[k] = true;
        if (e.key === ' ') {
          e.preventDefault();
          self.jumpHeld = true;
          if (App() && App().mode === 'fpv') H3D.Player.jump();
        }
        if (!App() || !App().started) return;
        if (!e.repeat && App().mode==='fpv' && ['1','2','3'].includes(k))
          H3D.Travel.set(['fpv','hike','drive'][Number(k)-1]);
        if (!e.repeat && k === 'f' && App().mode === 'fpv' && !H3D.Player.driving) {
          H3D.Player.setFly(!H3D.Player.fly);
        }
        if (k === 'escape') App().onEscape();
        if (k === 'm') App().toggleMap();
      });
      window.addEventListener('keyup', function (e) {
        self.keys[e.key.toLowerCase()] = false;
        if (e.key === ' ') self.jumpHeld = false;
      });

      /* ---- pointer: orbit drag/pinch/pan, FPV drag look + pointer lock ---- */
      var pointers = new Map(), lastPinch = 0;
      canvas.addEventListener('pointerdown', function (e) {
        canvas.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, [e.clientX, e.clientY]);
        if (App()) App().orbit.goal = null;
        if (App() && App().mode === 'fpv' && e.pointerType === 'mouse' &&
            document.pointerLockElement !== canvas && canvas.requestPointerLock) {
          canvas.requestPointerLock();
        }
      });
      function endPointer(e) {
        pointers.delete(e.pointerId); lastPinch = 0;
      }
      canvas.addEventListener('pointerup', endPointer);
      canvas.addEventListener('pointercancel', endPointer);
      document.addEventListener('mousemove', function (e) {
        if (App() && App().mode === 'fpv' &&
            document.pointerLockElement === canvas) {
          H3D.Player.tyaw -= e.movementX * 0.0022;
          H3D.Player.tpitch = U.clamp(
            H3D.Player.tpitch - e.movementY * 0.0022, -1.45, 1.45);
        }
      });
      canvas.addEventListener('pointermove', function (e) {
        if (!pointers.has(e.pointerId) || !App()) return;
        var prev = pointers.get(e.pointerId);
        pointers.set(e.pointerId, [e.clientX, e.clientY]);
        var dx = e.clientX - prev[0], dy = e.clientY - prev[1];
        if (App().mode === 'fpv') {
          if (document.pointerLockElement !== canvas) {
            H3D.Player.tyaw -= dx * 0.0045;
            H3D.Player.tpitch = U.clamp(
              H3D.Player.tpitch - dy * 0.0045, -1.45, 1.45);
          }
          return;
        }
        var o = App().orbit;
        if (pointers.size === 1) {
          if (e.shiftKey || e.buttons === 2) App().panOrbit(dx, dy);
          else {
            o.goalYaw -= dx * 0.005;
            o.goalPitch = U.clamp(o.goalPitch + dy * 0.005, 0.10, 1.52);
          }
        } else if (pointers.size === 2) {
          var pts = Array.from(pointers.values());
          var d = Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]);
          if (lastPinch > 0 && d > 0) {
            o.goalDist = U.clamp(o.goalDist * lastPinch / d, 60, 4200);
          }
          lastPinch = d;
        }
        if (H3D.Quality) H3D.Quality.forceRender = true;
      });
      canvas.addEventListener('wheel', function (e) {
        if (!App() || App().mode !== 'orbit') return;
        e.preventDefault();
        var o = App().orbit;
        o.goal = null;
        o.goalDist = U.clamp(o.goalDist * Math.exp(e.deltaY * 0.0012), 60, 4200);
      }, { passive: false });
      canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

      /* ---- joystick (radial deadzone + response curve) ---- */
      var joy = document.getElementById('joy');
      var knob = document.getElementById('joyKnob');
      var joyId = null;
      function joyMove(e) {
        var r = joy.getBoundingClientRect();
        var dx = e.clientX - (r.left + r.width / 2);
        var dy = e.clientY - (r.top + r.height / 2);
        var max = r.width / 2 - 10;
        var len = Math.hypot(dx, dy);
        if (len > max) { dx *= max / len; dy *= max / len; }
        knob.style.transform =
          'translate(calc(-50% + ' + dx + 'px),calc(-50% + ' + dy + 'px))';
        var jx = dx / max, jy = dy / max;
        var mag = Math.hypot(jx, jy), dead = 0.14;
        if (mag <= dead) { jx = 0; jy = 0; }
        else {
          var scaled = Math.pow(Math.min(1, (mag - dead) / (1 - dead)), 1.25);
          jx = jx / mag * scaled; jy = jy / mag * scaled;
        }
        self.joy.x = jx; self.joy.y = jy;
      }
      joy.addEventListener('pointerdown', function (e) {
        joyId = e.pointerId;
        joy.setPointerCapture(joyId);
        joyMove(e); e.stopPropagation();
      });
      joy.addEventListener('pointermove', function (e) {
        if (e.pointerId === joyId) joyMove(e);
      });
      function joyEnd(e) {
        if (e.pointerId === joyId) {
          joyId = null; self.joy.x = 0; self.joy.y = 0;
          knob.style.transform = 'translate(-50%,-50%)';
        }
      }
      joy.addEventListener('pointerup', joyEnd);
      joy.addEventListener('pointercancel', joyEnd);

      /* ---- FPV buttons ---- */
      function holdButton(id, onDown, onUp) {
        var b = document.getElementById(id);
        b.addEventListener('pointerdown', function (e) {
          e.preventDefault(); onDown();
        });
        ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) {
          b.addEventListener(ev, onUp);
        });
      }
      holdButton('btnJump', function () {
        self.jumpHeld = true;
        if (App() && App().mode === 'fpv') H3D.Player.jump();
      }, function () { self.jumpHeld = false; });
      holdButton('btnDown', function () { self.downHeld = true; },
        function () { self.downHeld = false; });
      document.getElementById('btnFly').addEventListener('click', function () {
        H3D.Player.setFly(!H3D.Player.fly);
      });
      document.getElementById('btnRun').addEventListener('click', function () {
        H3D.Player.sprintTouch = !H3D.Player.sprintTouch;
        this.classList.toggle('on', H3D.Player.sprintTouch);
      });
    },

    /* Current movement intent for Player.step(). */
    moveState: function () {
      var k = this.keys, fwd = 0, strafe = 0;
      if (k['w'] || k['arrowup']) fwd += 1;
      if (k['s'] || k['arrowdown']) fwd -= 1;
      if (k['a'] || k['arrowleft']) strafe -= 1;
      if (k['d'] || k['arrowright']) strafe += 1;
      fwd += this.padY-this.joy.y; strafe += this.padX+this.joy.x;
      return {
        fwd: fwd, strafe: strafe,
        sprint: !!(k['shift']),
        jumpHeld: this.jumpHeld,
        downHeld: this.downHeld || !!(k['c'] || k['control'])
      };
    },
    orbitPanKeys: function () {
      var k = this.keys;
      return {
        fwd: (k['w'] || k['arrowup'] ? 1 : 0) - (k['s'] || k['arrowdown'] ? 1 : 0),
        strafe: (k['d'] || k['arrowright'] ? 1 : 0) - (k['a'] || k['arrowleft'] ? 1 : 0)
      };
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
