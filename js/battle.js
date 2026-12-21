/* loreOS cheat-code battle: a stick figure vs. a sticky ball that rolls down
 * the real page, peeling off the components it touches (links, chips, icons,
 * headings, whole windows) and growing as it goes. The camera (window scroll)
 * follows the ball through the whole page. Absorbed elements are copied onto
 * the ball and hidden in place; every one is put back, and the scroll
 * position restored, when the fight ends or is skipped. No deps.
 *
 * Coordinates: the ball, page components and flying pieces live in page
 * coordinates (px from the top of the document); the stick figure, hit words
 * and banners live in screen coordinates (px from the top of the viewport).
 *
 * Each round the stick figure builds a weapon (sword, hammer, throwing stars,
 * shield) out of components pulled off the page.
 *
 * window.LoreBattle.start({ onEnd }) / .stop() / .running() */
(function () {
  'use strict';

  var INK = '#1c1a2e';
  var F = 1.4;                        // stick figure scale
  var PICK_SEL = [
    'a', 'button', 'img', 'svg', 'input', 'label', 'h1', 'h2', 'h3', 'h4', 'p', 'li', 'pre', 'code',
    '.light', '.chip', '.win', '.win-bar', '.win-title', '.term-out', '.tk-cmd', '.cursor',
    '.hero-avatar', 'span'
  ].join(',');
  var NO_PICK = '.lore-battle, .lore-toast';
  var MAX_STYLED_DESCENDANTS = 80;    // deep style copy limit per absorbed element
  var MAX_VISIBLE_ITEMS = 90;         // older copies are buried (removed) past this
  var GROW = 0.1;                     // ball area gained per px² absorbed
  var R0 = 30;                        // starting radius
  var RESCAN_EVERY = 1.0;             // seconds between page re-scans
  var SCROLL_KEYS = { ' ': 1, PageDown: 1, PageUp: 1, Home: 1, End: 1, ArrowUp: 1, ArrowDown: 1 };

  var overlay = null, canvas = null, ctx = null, flyEl = null, ballEl = null, layerEl = null,
    coreEl = null, faceEl = null, weaponEl = null, pupils = [];
  var raf = 0, lastTs = 0, vw = 0, vh = 0, scrollX0 = 0, scrollY0 = 0;
  var st = null;

  function rand(a, b) { return a + Math.random() * (b - a); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function easeInOut(p) { return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; }
  function groundY() { return vh - 24; }                 // screen y of the floor
  function pageGround() { return st.camY + groundY(); }  // the same floor in page y
  function docHeight() { return document.documentElement.scrollHeight; }
  function maxScroll() { return Math.max(0, docHeight() - vh); }
  function div(cls, parent) { var d = document.createElement('div'); d.className = cls; if (parent) parent.appendChild(d); return d; }
  function scrollToY(y) {
    try { window.scrollTo({ top: y, left: scrollX0, behavior: 'instant' }); }
    catch (e) { window.scrollTo(scrollX0, y); }
  }

  /* ------------------------------------------------------------ page scan */

  function measure(c) {
    var r = c.el.getBoundingClientRect();
    c.l = r.left + window.scrollX; c.t = r.top + window.scrollY; c.w = r.width; c.h = r.height;
    c.size = Math.max(r.width, r.height);
  }

  // Fixed/sticky boxes (menubar, dock) move with the scroll, so they are left
  // alone: their page position is not stable.
  function findFixedRoots() {
    var set = new Set(), all = document.body.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var pos = window.getComputedStyle(all[i]).position;
      if (pos === 'fixed' || pos === 'sticky') set.add(all[i]);
    }
    return set;
  }

  function inFixed(el) {
    for (var n = el; n && n !== document.body; n = n.parentElement) if (st.fixed.has(n)) return true;
    return false;
  }

  function gather() {
    var out = [], area = vw * vh, docH = docHeight(), sy = window.scrollY, sx = window.scrollX;
    var nodes = document.body.querySelectorAll(PICK_SEL);
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.closest(NO_PICK) || el.ownerSVGElement) continue; // whole <svg> only
      var r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) continue;
      if (r.right + sx < 0 || r.left + sx > vw || r.bottom + sy < 0 || r.top + sy > docH) continue;
      if (r.width * r.height > area * 0.7 || r.width > vw * 0.98) continue;
      if (inFixed(el)) continue;
      var cs = window.getComputedStyle(el);
      if (cs.visibility !== 'visible' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
      var c = { el: el, taken: false, swallowed: null };
      measure(c);
      out.push(c);
    }
    return out;
  }

  // Re-scan the page: picks up components that were not measurable at start
  // (the cheat code's CRT boot animation squashes <body> for its first
  // second) and follows layout changes such as new terminal output.
  function refresh() {
    // Measurements taken while <body> is transformed (CRT boot) are garbage;
    // keep the last good ones and try again on the next scan.
    var tf = window.getComputedStyle(document.body).transform;
    if (tf && tf !== 'none') return;
    var fresh = gather(), seen = new Set(), known = new Map();
    fresh.forEach(function (c) { seen.add(c.el); });
    st.cands = st.cands.filter(function (c) { return c.taken || seen.has(c.el); });
    st.cands.forEach(function (c) { known.set(c.el, c); });
    fresh.forEach(function (n) {
      var c = known.get(n.el);
      if (!c) st.cands.push(n);
      else if (!c.taken) { c.l = n.l; c.t = n.t; c.w = n.w; c.h = n.h; c.size = n.size; }
    });
  }

  /* ------------------------------------------------------------ hide / restore */

  function hide(el) {
    var rec = { el: el, v: el.style.getPropertyValue('visibility'), p: el.style.getPropertyPriority('visibility') };
    el.style.setProperty('visibility', 'hidden', 'important');
    st.hidden.push(rec);
    return rec;
  }

  function unhide(rec, animate, delay) {
    var i = st ? st.hidden.indexOf(rec) : -1;
    if (i >= 0) st.hidden.splice(i, 1);
    if (rec.v) rec.el.style.setProperty('visibility', rec.v, rec.p);
    else rec.el.style.removeProperty('visibility');
    if (rec.el.getAttribute('style') === '') rec.el.removeAttribute('style');
    if (animate && rec.el.animate) {
      rec.el.animate([{ opacity: 0 }, { opacity: 1 }],
        { duration: 420, delay: delay || 0, easing: 'steps(5)', fill: 'backwards' });
    }
  }

  /* ------------------------------------------------------------ cloning */

  function styleText(src, extra) {
    var cs = window.getComputedStyle(src), parts = [];
    for (var i = 0; i < cs.length; i++) {
      var p = cs[i];
      parts.push(p + ':' + cs.getPropertyValue(p));
    }
    return parts.join(';') + ';transition:none;animation:none;' + (extra || '');
  }

  // A detached copy that looks like `el` without relying on the page's
  // ancestor selectors: computed styles are inlined on the root and on up to
  // MAX_STYLED_DESCENDANTS of its descendants.
  function styledClone(el, w, h) {
    var clone = el.cloneNode(true);
    var srcAll = el.querySelectorAll('*'), dstAll = clone.querySelectorAll('*');
    clone.style.cssText = styleText(el,
      'position:relative;left:0;top:0;right:auto;bottom:auto;margin:0;box-sizing:border-box;' +
      'width:' + w + 'px;height:' + h + 'px;visibility:visible;opacity:1;transform:none;' +
      'pointer-events:none;max-width:none;max-height:none;');
    var n = Math.min(srcAll.length, dstAll.length, MAX_STYLED_DESCENDANTS);
    for (var i = 0; i < n; i++) dstAll[i].style.cssText = styleText(srcAll[i], 'pointer-events:none;');
    [clone].concat(Array.prototype.slice.call(dstAll)).forEach(function (node) {
      node.removeAttribute('id');
      node.removeAttribute('for');
      node.removeAttribute('name');
    });
    if ('value' in el && el.value != null) { try { clone.value = el.value; } catch (e) { /* ignore */ } }
    return clone;
  }

  /* ------------------------------------------------------------ ball */

  function gate() { return st.ball.r * st.gate; }

  // The ball's radius follows its mass (r²) up to a cap that keeps it on
  // screen; mass keeps counting past the cap so losing a few pieces after a
  // hit does not deflate a fully grown ball.
  function sizeBall() {
    var b = st.ball;
    b.r = Math.max(R0, Math.min(Math.sqrt(b.mass), Math.min(vw, vh) * 0.32));
  }

  // Take a component off the page: hide it in place and mark it (and any
  // candidates inside it) as taken. Returns the record needed to restore it.
  function take(c) {
    measure(c);
    var rec = hide(c.el);
    c.taken = true;
    c.swallowed = [];
    for (var i = 0; i < st.cands.length; i++) {
      var o = st.cands[i];
      if (!o.taken && o !== c && c.el.contains(o.el)) { o.taken = true; c.swallowed.push(o); }
    }
    return rec;
  }

  function makeWrap(c, parent) {
    var wrap = div('lore-battle-item', parent);
    wrap.style.width = c.w + 'px';
    wrap.style.height = c.h + 'px';
    wrap.appendChild(styledClone(c.el, c.w, c.h));
    return wrap;
  }

  function placeOnBall(item) {
    item.wrap.style.transform = 'rotate(' + item.a + 'rad) translate(' + item.d + 'px,0) rotate(' +
      (Math.PI / 2 + item.tilt) + 'rad) scale(' + item.s + ') translate(-50%,-50%)';
  }

  // Stick an item (already holding a hidden page component) onto the ball at
  // page point (px, py).
  function stick(item, px, py, depth) {
    var b = st.ball;
    item.buried = false;
    item.a = Math.atan2(py - b.y, px - b.x) - b.angle;
    item.d = b.r * depth;
    item.tilt = rand(-0.5, 0.5);
    item.s = Math.min(1, (b.r * 1.15) / item.c.size); // big windows stay close to the ball
    item.area = item.c.w * item.c.h;
    layerEl.appendChild(item.wrap);
    placeOnBall(item);
    b.stuck.push(item);
    // Keep the DOM light: the oldest copies are deep inside the ball anyway.
    if (b.stuck.length - st.buried > MAX_VISIBLE_ITEMS) {
      var old = b.stuck[st.buried];
      old.wrap.remove();
      old.buried = true;
      st.buried += 1;
    }
    b.mass += item.area * GROW + 260;
    sizeBall();
  }

  function absorb(c) {
    var rec = take(c);
    var item = { c: c, wrap: makeWrap(c, layerEl), rec: rec };
    stick(item, c.l + c.w / 2, c.t + c.h / 2, rand(0.5, 0.95));
  }

  function knockOff(n, dir) {
    var b = st.ball;
    for (var i = 0; i < n && b.stuck.length > st.buried; i++) {
      var it = b.stuck.pop(); // outermost layer first
      var ang = b.angle + it.a;
      flyEl.appendChild(it.wrap);
      st.flying.push({
        it: it, mode: 'fly', t: 0,
        x: b.x + Math.cos(ang) * it.d, y: b.y + Math.sin(ang) * it.d,
        rot: ang + Math.PI / 2 + it.tilt, s: it.s,
        vx: dir * rand(220, 560), vy: rand(-640, -320), spin: rand(-9, 9)
      });
      b.mass = Math.max(R0 * R0, b.mass - it.area * GROW - 260);
      sizeBall();
    }
  }

  function stepFlying(dt) {
    for (var i = st.flying.length - 1; i >= 0; i--) {
      var f = st.flying[i];
      f.t += dt;
      if (f.mode === 'fly') {
        f.vy += 1500 * dt; f.x += f.vx * dt; f.y += f.vy * dt; f.rot += f.spin * dt;
        if (f.t > 0.6) {
          measure(f.it.c);
          var c = f.it.c;
          f.mode = 'home'; f.t = 0;
          f.from = { x: f.x, y: f.y, rot: f.rot, s: f.s };
          f.to = { x: c.l + c.w / 2, y: c.t + c.h / 2, rot: Math.round(f.rot / (Math.PI * 2)) * Math.PI * 2, s: 1 };
        }
      } else {
        var p = easeInOut(Math.min(f.t / 0.55, 1));
        f.x = f.from.x + (f.to.x - f.from.x) * p;
        f.y = f.from.y + (f.to.y - f.from.y) * p;
        f.rot = f.from.rot + (f.to.rot - f.from.rot) * p;
        f.s = f.from.s + (f.to.s - f.from.s) * p;
        if (p >= 1) {
          // Landed back in its slot: show the real element again.
          f.it.wrap.remove();
          unhide(f.it.rec, false);
          f.it.c.taken = false;
          (f.it.c.swallowed || []).forEach(function (o) { o.taken = false; });
          st.flying.splice(i, 1);
        }
      }
    }
  }

  /* ------------------------------------------------------------ weapons */

  // Each round the stick figure yanks components off the page and they fly
  // into his hand to form a weapon. Parts live in screen coordinates while
  // held; when the weapon breaks they fly home like knocked-off pieces.

  function aspect(c) { return Math.max(c.w, c.h) / Math.max(1, Math.min(c.w, c.h)); }
  function isLong(c) { return aspect(c) >= 3.5 && c.size >= 60 && c.size <= 700; }
  function isChunky(c) { return aspect(c) <= 1.8 && c.size >= 28 && c.size <= 220; }
  function isSmall(c) { return c.size >= 12 && c.size <= 90; }

  // lx: distance from the hand along the arm; lrot: rotation of the part's
  // long side relative to the arm; len: on-screen length of the long side.
  var WEAPONS = {
    sword: { reach: 150, parts: [
      { pick: isSmall, len: 48, thick: 16, lx: 6, lrot: Math.PI / 2 },    // cross-guard
      { pick: isLong, len: 180, thick: 18, lx: 100, lrot: 0 }             // blade
    ] },
    hammer: { reach: 120, parts: [
      { pick: isLong, len: 120, thick: 14, lx: 56, lrot: 0 },             // handle
      { pick: isChunky, len: 84, thick: 56, lx: 124, lrot: Math.PI / 2 }  // head
    ] },
    stars: { reach: 320, parts: [0, 1, 2, 3, 4].map(function (i) {
      return { pick: isSmall, len: 36, thick: 18, lx: 8, ly: (i - 2) * 6, lrot: 0 };
    }) },
    shield: { reach: 0, parts: [
      { pick: isLong, len: 160, thick: 44, lx: 24, lrot: Math.PI / 2 }    // held upright
    ] }
  };

  // Nearest untaken component that fits; onScreenOnly limits it to ones the
  // visitor can see get pulled off the page.
  function pickPart(test, onScreenOnly) {
    var best = null, bestD = Infinity, fx = st.fig.x, fy = pageGround() - 60;
    for (var i = 0; i < st.cands.length; i++) {
      var c = st.cands[i];
      if (c.taken || !test(c)) continue;
      if (onScreenOnly && !(c.t + c.h > st.camY && c.t < st.camY + vh)) continue;
      var dx = c.l + c.w / 2 - fx, dy = c.t + c.h / 2 - fy, d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  }

  // Late in the fight the ball has eaten most of the page, so the figure
  // rips a fitting piece back off the ball instead. Returns its screen pose.
  function stealFromBall(test) {
    var b = st.ball, pick = -1, i;
    for (i = b.stuck.length - 1; i >= st.buried && i >= b.stuck.length - 40; i--) {
      if (test(b.stuck[i].c)) { pick = i; break; }
    }
    if (pick < 0 && b.stuck.length > st.buried) pick = b.stuck.length - 1;
    if (pick < 0) return null;
    var it = b.stuck.splice(pick, 1)[0], ang = b.angle + it.a;
    b.mass = Math.max(R0 * R0, b.mass - it.area * GROW - 260);
    sizeBall();
    return {
      c: it.c, rec: it.rec, wrap: it.wrap, rot: ang + Math.PI / 2 + it.tilt, s: it.s,
      x: b.x + Math.cos(ang) * it.d, y: b.y - st.camY + Math.sin(ang) * it.d
    };
  }

  // A source for one weapon part: on-screen page component, else a piece of
  // the ball, else anything left on the page.
  function sourcePart(test) {
    var c = pickPart(test, true) || pickPart(isSmall, true);
    if (!c) {
      var stolen = stealFromBall(test);
      if (stolen) { weaponEl.appendChild(stolen.wrap); return stolen; }
      c = pickPart(test, false) || pickPart(isSmall, false);
    }
    if (!c) return null;
    var rec = take(c);
    return {
      c: c, rec: rec, wrap: makeWrap(c, weaponEl), rot: 0, s: 1,
      x: c.l + c.w / 2, y: c.t + c.h / 2 - st.camY
    };
  }

  function armWeapon(kind) {
    var spec = WEAPONS[kind];
    if (st.weapon) breakWeapon();
    st.weapon = { kind: kind, reach: spec.reach, parts: [] };
    spec.parts.forEach(function (ps, i) {
      var src = sourcePart(ps.pick);
      if (!src) return; // nothing left anywhere: fight with less
      var c = src.c;
      // Scale the long side to the part's length; stretch the short side
      // only as much as needed to keep thin parts (text lines) readable.
      var wide = c.w >= c.h, along = Math.min(3, ps.len / c.size);
      var across = Math.max(along, Math.min(4, ps.thick / Math.max(1, Math.min(c.w, c.h))));
      src.wrap.classList.add('lore-battle-weapon');
      st.weapon.parts.push({
        c: c, rec: src.rec, wrap: src.wrap, mode: 'arming', t: -i * 0.12,
        lx: ps.lx, ly: ps.ly || 0, lrot: ps.lrot + (wide ? 0 : Math.PI / 2),
        sx: wide ? along : across, sy: wide ? across : along,
        from: { x: src.x, y: src.y, rot: src.rot, s: src.s },
        x: src.x, y: src.y, rot: src.rot, curX: src.s, curY: src.s
      });
    });
  }

  // Right hand position (screen) and arm direction for the current pose.
  function handInfo() {
    var f = st.fig, a = poseAngles(f.pose, st.t);
    var cl = Math.cos(a.lean), sl = Math.sin(a.lean);
    var bx = Math.sin(a.armR) * 28, by = -32 + Math.cos(a.armR) * 28;
    var dx = Math.sin(a.armR), dy = Math.cos(a.armR);
    return {
      x: f.x + (bx * cl - by * sl) * F,
      y: groundY() - 36 * F - f.lift + (bx * sl + by * cl) * F,
      ang: Math.atan2(dx * sl + dy * cl, dx * cl - dy * sl)
    };
  }

  // Let go of a part: it tumbles, then flies home and the page shows it again.
  function release(p, dir) {
    p.wrap.classList.remove('lore-battle-weapon');
    var w = st.weapon, i = w ? w.parts.indexOf(p) : -1;
    if (i >= 0) w.parts.splice(i, 1);
    st.flying.push({
      it: p, mode: 'fly', t: 0, x: p.x, y: p.y + st.camY, rot: p.rot, s: Math.min(p.curX, p.curY),
      vx: dir * rand(150, 450), vy: rand(-620, -300), spin: rand(-9, 9)
    });
  }

  function breakWeapon() {
    if (!st.weapon) return;
    st.weapon.parts.slice().forEach(function (p) { if (p.mode !== 'thrown') release(p, Math.random() < 0.7 ? 1 : -1); });
  }

  function throwStar() {
    var w = st.weapon;
    if (!w) return;
    for (var i = 0; i < w.parts.length; i++) {
      var p = w.parts[i];
      if (p.mode === 'arming' || p.mode === 'held') { p.mode = 'thrown'; p.t = 0; return; }
    }
  }

  function stepWeapon(dt) {
    var w = st.weapon;
    if (!w) return;
    var h = handInfo(), b = st.ball;
    w.parts.slice().forEach(function (p) {
      p.t += dt;
      if (p.t < 0) return; // staggered pick-up
      if (p.mode === 'thrown') {
        // Homes in on the ball; on impact knocks a piece off and bounces away.
        var dx = b.x - p.x, dy = b.y - st.camY - p.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
        p.x += dx / d * 1400 * dt; p.y += dy / d * 1400 * dt; p.rot += 18 * dt;
        if (d < b.r * 0.85 + 10 || p.t > 2) {
          knockOff(1, 1);
          pop('PEW', p.x, p.y - 30, '#7fe0ff', 22);
          shake(5);
          b.vx += 160;
          release(p, -1);
        }
        return;
      }
      var tx = h.x + Math.cos(h.ang) * p.lx - Math.sin(h.ang) * p.ly;
      var ty = h.y + Math.sin(h.ang) * p.lx + Math.cos(h.ang) * p.ly;
      var trot = h.ang + p.lrot;
      if (p.mode === 'arming') {
        var k = easeInOut(clamp(p.t / 0.6, 0, 1));
        p.x = p.from.x + (tx - p.from.x) * k;
        p.y = p.from.y + (ty - p.from.y) * k;
        p.rot = p.from.rot + (trot - p.from.rot) * k;
        p.curX = p.from.s + (p.sx - p.from.s) * k;
        p.curY = p.from.s + (p.sy - p.from.s) * k;
        if (p.t >= 0.6) p.mode = 'held';
      } else {
        p.x = tx; p.y = ty; p.rot = trot; p.curX = p.sx; p.curY = p.sy;
      }
    });
    if (!w.parts.length) st.weapon = null;
  }

  // The ball rolls over the shield too.
  function feedWeaponToBall() {
    if (!st.weapon) return;
    st.weapon.parts.slice().forEach(function (p) {
      p.wrap.classList.remove('lore-battle-weapon');
      stick({ c: p.c, wrap: p.wrap, rec: p.rec }, p.x, p.y + st.camY, 0.9);
    });
    st.weapon = null;
  }

  function touching(c) {
    var b = st.ball;
    var nx = clamp(b.x, c.l, c.l + c.w), ny = clamp(b.y, c.t, c.t + c.h);
    var dx = b.x - nx, dy = b.y - ny, reach = b.r * 0.9;
    return dx * dx + dy * dy < reach * reach;
  }

  function collect() {
    var got = 0, limit = gate();
    for (var i = 0; i < st.cands.length && got < 2; i++) {
      var c = st.cands[i];
      if (c.taken || c.size > limit) continue;
      if (touching(c)) { absorb(c); got++; }
    }
  }

  function pickTarget() {
    var b = st.ball, best = null, bestD = Infinity, limit = gate();
    for (var i = 0; i < st.cands.length; i++) {
      var c = st.cands[i];
      if (c.taken || c.size > limit || c.skipUntil > st.t) continue;
      var dx = c.l + c.w / 2 - b.x, dy = c.t + c.h / 2 - b.y;
      var d = Math.sqrt(dx * dx + dy * dy) * rand(0.8, 1.2);
      if (d < bestD) { bestD = d; best = c; }
    }
    if (best) return { x: best.l + best.w / 2, y: best.t + best.h / 2, c: best };
    return { x: rand(b.r, vw - b.r), y: rand(b.r + 50, docHeight() - b.r), c: null };
  }

  function steer(tx, ty, speed, dt, bounded) {
    var b = st.ball, dx = tx - b.x, dy = ty - b.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
    var want = Math.min(speed, d * 4);
    var k = Math.min(1, dt * 3.2);
    b.vx += (dx / d * want - b.vx) * k;
    b.vy += (dy / d * want - b.vy) * k;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    if (bounded) {
      b.x = clamp(b.x, b.r, vw - b.r);
      b.y = clamp(b.y, b.r + 50, docHeight() - b.r - 10);
    }
    var sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
    b.angle += (b.vx >= 0 ? 1 : -1) * sp * dt / b.r;
    return d;
  }

  function forage(dt) {
    var b = st.ball;
    st.retarget -= dt;
    // A target the ball has chased for a while without reaching (tucked
    // into a corner it cannot roll into) is skipped for a bit.
    if (st.target && st.target.c && !st.target.c.taken && st.t - st.target.since > 2.5) {
      st.target.c.skipUntil = st.t + 10;
      st.target = null;
    }
    if (st.retarget <= 0 || !st.target || (st.target.c && st.target.c.taken)) {
      var next = pickTarget();
      next.since = st.target && st.target.c && st.target.c === next.c ? st.target.since : st.t;
      st.target = next;
      st.retarget = 0.5;
    }
    steer(st.target.x, st.target.y, 320 + b.r * 1.8, dt, true);
  }

  // The camera keeps the ball in view while it forages, and holds still for
  // fights so the stick figure's floor does not move under the ball.
  function stepCamera(dt) {
    if (!st.follow) { st.camMoving = false; return; }
    var target = clamp(st.ball.y - vh * 0.5, 0, maxScroll());
    var delta = target - st.camY;
    st.camY += delta * Math.min(1, dt * 2.2);
    st.camMoving = Math.abs(delta) > 40;
  }

  function contactPoint() {
    var reach = st.weapon ? st.weapon.reach : 0;
    return { x: st.fig.x + 30 * F + st.ball.r + reach, y: pageGround() - st.ball.r };
  }

  function charge(dt) {
    var p = contactPoint();
    return steer(p.x, p.y, 560 + st.ball.r * 2, dt, true) < 12;
  }

  /* ------------------------------------------------------------ script */

  function pop(text, x, y, color, size) {
    st.pops.push({ text: text, x: x, y: y, color: color || '#e3b341', size: size || 48, t: 0, life: 1.1 });
  }
  function shake(px) { st.shake = Math.max(st.shake, px); }
  function later(sec, fn) { st.later.push({ at: st.t + sec, fn: fn }); }
  function banner(text, sec) {
    st.banner = text;
    if (sec) later(sec, function () { if (st.banner === text) st.banner = null; });
  }

  function hit(word, color, n) {
    pop(word, st.fig.x + 110, groundY() - 190, color);
    knockOff(n, 1);
    shake(12);
    st.ball.vx = 720; st.ball.vy = -380;
  }

  function foragePhase(d, enter) {
    return {
      d: d,
      enter: function () { st.follow = true; if (enter) enter(); },
      update: function (dt) { forage(dt); }
    };
  }

  function chargePhase(kind) {
    return {
      d: 3.5,
      enter: function () { st.follow = false; armWeapon(kind); st.fig.pose = 'guard'; },
      update: function (dt) { return charge(dt); }
    };
  }

  function attack(pose) { st.fig.pose = pose; st.fig.attackT = 0; }

  // Each phase: d (seconds) or update() returning true to finish early.
  function buildScript() {
    var figHome = Math.max(90, vw * 0.16);
    var returnFrom = 0;
    return [
      { d: 1.3, enter: function () { st.fig.pose = 'walk'; },
        update: function (dt, p) {
          st.fig.x = -60 + (figHome + 60) * p;
          // Roll on screen, then start eating straight away.
          if (st.ball.x > vw - st.ball.r - 4) steer(vw * 0.7, pageGround() - st.ball.r, 320, dt, false);
          else forage(dt);
        } },
      foragePhase(1.2, function () { st.fig.pose = 'idle'; banner('ROUND 1 · FIGHT!', 1.2); }),
      foragePhase(6.5),
      chargePhase('sword'),
      { d: 0.9, enter: function () {
          attack('swing');
          later(0.18, function () { hit('SLASH!', '#e3b341', 4); });
          later(0.5, breakWeapon);
          later(0.6, function () { st.fig.pose = 'idle'; });
        },
        update: function (dt) { forage(dt); } },

      foragePhase(7, function () { st.gate = 2.8; banner('ROUND 2', 1.2); }),
      chargePhase('hammer'),
      { d: 1.0, enter: function () {
          attack('smash');
          later(0.3, function () { hit('BONK!', '#ff8bd0', 5); });
          later(0.65, breakWeapon);
          later(0.75, function () { st.fig.pose = 'idle'; });
        },
        update: function (dt) { forage(dt); } },

      foragePhase(7, function () { st.gate = 3.5; banner('ROUND 3', 1.2); }),
      chargePhase('stars'),
      { d: 1.6, enter: function () {
          attack('throw');
          for (var i = 0; i < 5; i++) later(0.08 + i * 0.22, throwStar);
          later(1.3, function () { pop('KAPOW!', st.fig.x + 150, groundY() - 200, '#7ee787'); shake(10); st.fig.pose = 'taunt'; });
          later(2.4, function () { if (st.fig.pose === 'taunt') st.fig.pose = 'idle'; });
        },
        update: function (dt) { forage(dt); } },

      foragePhase(8, function () {
        st.gate = 4.2;
        banner('FINAL ROUND', 1.2);
        later(7.0, function () { pop('uh oh', st.fig.x, groundY() - 150, '#fbfaf6', 26); });
      }),
      // Wind-up: the ball backs off across the screen while he raises a shield.
      { d: 1.4, enter: function () { st.follow = false; armWeapon('shield'); st.fig.pose = 'block'; },
        update: function (dt) { steer(vw - st.ball.r * 0.6, pageGround() - st.ball.r, 520, dt, false); } },
      { d: 4.0,
        update: function (dt) {
          var b = st.ball, f = st.fig;
          steer(f.x - 80, pageGround() - b.r, 640 + b.r * 2, dt, false);
          var bx = b.x, by = b.y - st.camY; // ball in screen coordinates
          if (!f.stuck && bx - b.r < f.x + 12 * F + 24) {
            var hipY = groundY() - 36 * F - f.lift;
            feedWeaponToBall();
            f.stuck = { a: Math.atan2(hipY - by, f.x - bx) - b.angle };
            f.pose = 'flail';
            pop('K.O.!', vw / 2, vh * 0.32, '#e3b341', 72);
            shake(16);
            return true;
          }
        } },
      { d: 2.4, enter: function () { later(0.5, function () { banner('THE BALL WINS'); }); },
        update: function (dt) { steer(-st.ball.r * 2 - 200, pageGround() - st.ball.r, 700, dt, false); } },
      { d: 1.0, enter: function () {
          // Glide back to where the visitor was before the fight.
          ballEl.style.display = 'none';
          st.banner = null;
          returnFrom = st.camY;
        },
        update: function (dt, p) { st.camY = returnFrom + (scrollY0 - returnFrom) * easeInOut(p); } },
      { d: 1.4, enter: function () {
          // The page puts itself back together.
          st.camY = scrollY0;
          st.hidden.slice().forEach(function (rec, i) { unhide(rec, true, Math.min(i * 10, 700)); });
        },
        update: function () {} }
    ];
  }

  /* ------------------------------------------------------------ update */

  function step(dt) {
    st.t += dt;
    st.shake *= Math.pow(0.02, dt);

    for (var i = st.later.length - 1; i >= 0; i--) {
      if (st.t >= st.later[i].at) { var job = st.later.splice(i, 1)[0]; job.fn(); }
    }

    var ph = st.script[st.phase];
    if (!ph) { stop(); return; }
    if (!ph.started) { ph.started = true; ph.t0 = st.t; if (ph.enter) ph.enter(); }
    var p = clamp((st.t - ph.t0) / ph.d, 0, 1);
    var done = ph.update(dt, p);
    if (done || p >= 1) st.phase += 1;

    stepCamera(dt);

    var f = st.fig;
    if (f.poseT > 0) { f.poseT -= dt; if (f.poseT <= 0 && (f.pose === 'kick' || f.pose === 'punch')) f.pose = 'idle'; }
    if (f.pose === 'jump') { f.jumpT += dt; f.lift = Math.max(0, Math.sin(Math.min(f.jumpT / 0.6, 1) * Math.PI) * 120); }
    else if (!f.stuck) f.lift = 0;

    f.attackT += dt;
    if (ballEl.style.display !== 'none') collect();
    stepWeapon(dt);
    stepFlying(dt);

    for (var m = st.pops.length - 1; m >= 0; m--) {
      st.pops[m].t += dt;
      if (st.pops[m].t > st.pops[m].life) st.pops.splice(m, 1);
    }
  }

  /* ------------------------------------------------------------ drawing */

  function renderBall() {
    var b = st.ball, sx = st.shakeX, sy = st.shakeY;
    ballEl.style.transform = 'translate(' + (b.x + sx) + 'px,' + (b.y - st.camY + sy) + 'px)';
    coreEl.style.width = coreEl.style.height = (b.r * 2) + 'px';
    layerEl.style.transform = 'rotate(' + b.angle + 'rad)';
    faceEl.style.fontSize = Math.max(28, b.r * 1.1) + 'px';
    var sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy) || 1;
    var lx = b.vx / sp * 0.05, ly = b.vy / sp * 0.05;
    for (var i = 0; i < pupils.length; i++) pupils[i].style.transform = 'translate(' + lx + 'em,' + ly + 'em)';
  }

  function renderWeapon() {
    if (!st.weapon) return;
    st.weapon.parts.forEach(function (p) {
      p.wrap.style.transform = 'translate(' + (p.x + st.shakeX) + 'px,' + (p.y + st.shakeY) + 'px) rotate(' +
        p.rot + 'rad) scale(' + p.curX + ',' + p.curY + ') translate(-50%,-50%)';
    });
  }

  function renderFlying() {
    for (var i = 0; i < st.flying.length; i++) {
      var f = st.flying[i];
      f.it.wrap.style.transform = 'translate(' + f.x + 'px,' + (f.y - st.camY) + 'px) rotate(' + f.rot +
        'rad) scale(' + f.s + ') translate(-50%,-50%)';
    }
  }

  // Stick figure in a local frame: origin at the hip, +y is down.
  function limb(x0, y0, ang, len) {
    var x1 = x0 + Math.sin(ang) * len, y1 = y0 + Math.cos(ang) * len;
    ctx.moveTo(x0, y0); ctx.lineTo(x1, y1);
    return [x1, y1];
  }

  // Joint angles for a pose. Angle 0 points straight down, PI/2 points right
  // (toward the ball), PI points straight up.
  function poseAngles(pose, t) {
    var legL = 0, legR = 0, armL = 0, armR = 0, kneeL = 0, kneeR = 0, lean = 0;
    var at = st ? st.fig.attackT : 0, kind = st && st.weapon ? st.weapon.kind : '';
    if (pose === 'walk') {
      var w = Math.sin(t * 12);
      legL = w * 0.6; legR = -w * 0.6; armL = -w * 0.7; armR = w * 0.7;
    } else if (pose === 'idle') {
      legL = -0.35; legR = 0.35; armL = 2.3; armR = 2.0; kneeL = 0.3; kneeR = -0.2;
    } else if (pose === 'kick') {
      legL = -0.4; legR = 1.6; armL = -2.4; armR = 2.6; lean = -0.25;
    } else if (pose === 'punch') {
      var flip = Math.floor(t * 8) % 2;
      legL = -0.4; legR = 0.4; armL = flip ? 1.57 : 2.6; armR = flip ? 2.6 : 1.57; lean = 0.15;
    } else if (pose === 'taunt') {
      legL = -0.3; legR = 0.3; armL = -2.6 + Math.sin(t * 14) * 0.3; armR = 2.6 + Math.sin(t * 14) * 0.3;
    } else if (pose === 'jump') {
      legL = -0.9; legR = 0.9; kneeL = 1.6; kneeR = -1.6; armL = -2.8; armR = 2.8;
    } else if (pose === 'flail') {
      var fl = t * 22;
      legL = -0.5 + Math.sin(fl) * 0.8; legR = 0.5 + Math.cos(fl) * 0.8;
      armL = -2.2 + Math.sin(fl * 1.3) * 0.9; armR = 2.2 + Math.cos(fl * 1.1) * 0.9;
    } else if (pose === 'guard') {
      // Weapon up and ready; throwing stars are cocked behind the head.
      legL = -0.45; legR = 0.45; kneeL = 0.3; kneeR = -0.2; armL = 1.9;
      armR = kind === 'stars' ? 2.8 : 2.35 + Math.sin(t * 5) * 0.08;
    } else if (pose === 'swing') {
      var sp = easeInOut(clamp(at / 0.22, 0, 1));
      legL = -0.5; legR = 0.7; armL = -1.2; armR = 2.95 + (0.75 - 2.95) * sp; lean = 0.25 * sp;
    } else if (pose === 'smash') {
      var up = clamp(at / 0.18, 0, 1), down = easeInOut(clamp((at - 0.18) / 0.14, 0, 1));
      legL = -0.5; legR = 0.6; armL = 2.0;
      armR = at < 0.18 ? 2.35 + (3.5 - 2.35) * up : 3.5 + (1.1 - 3.5) * down;
      lean = at < 0.18 ? -0.15 * up : -0.15 + 0.45 * down;
    } else if (pose === 'throw') {
      var cyc = (at % 0.22) / 0.22;
      legL = -0.5; legR = 0.5; armL = 1.3; armR = 2.9 - 1.7 * cyc; lean = 0.12;
    } else if (pose === 'block') {
      legL = -0.6; legR = 0.3; kneeL = 0.4; armL = 1.5; armR = 1.75; lean = -0.12;
    }
    return { legL: legL, legR: legR, armL: armL, armR: armR, kneeL: kneeL, kneeR: kneeR, lean: lean };
  }

  function drawStick(pose, t) {
    var a = poseAngles(pose, t);
    var legL = a.legL, legR = a.legR, armL = a.armL, armR = a.armR, kneeL = a.kneeL, kneeR = a.kneeR, lean = a.lean;
    ctx.lineCap = 'round';
    // Ink outline first, then a light core, so the figure reads on both the
    // lavender desktop and the dark terminal windows.
    [[INK, 8], ['#fbfaf6', 4]].forEach(function (pass) {
      ctx.strokeStyle = pass[0];
      ctx.lineWidth = pass[1];
      ctx.save();
      ctx.beginPath();
      var k1 = limb(0, 0, legL, 18); limb(k1[0], k1[1], legL + kneeL, 18);
      var k2 = limb(0, 0, legR, 18); limb(k2[0], k2[1], legR + kneeR, 18);
      ctx.stroke();
      ctx.rotate(lean);
      ctx.beginPath();
      ctx.moveTo(0, 0); ctx.lineTo(0, -40);
      limb(0, -32, armL, 28); limb(0, -32, armR, 28);
      ctx.stroke();
      ctx.restore();
    });
    ctx.save();
    ctx.rotate(lean);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.fillStyle = '#fbfaf6';
    ctx.beginPath(); ctx.arc(0, -52, 12, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    // headband, so the hero has a bit of attitude
    ctx.strokeStyle = '#ff8bd0';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-11, -56); ctx.lineTo(11, -56); ctx.lineTo(-20, -54 + Math.sin(t * 9) * 4); ctx.stroke();
    ctx.restore();
  }

  function drawFighter() {
    var f = st.fig, b = st.ball;
    if (f.stuck && ballEl.style.display === 'none') return;
    ctx.save();
    if (f.stuck) {
      var ang = b.angle + f.stuck.a;
      ctx.translate(b.x + st.shakeX + Math.cos(ang) * (b.r + 22 * F),
        b.y - st.camY + st.shakeY + Math.sin(ang) * (b.r + 22 * F));
      ctx.rotate(ang + Math.PI / 2);
    } else {
      ctx.translate(f.x + st.shakeX, groundY() - 36 * F - f.lift + st.shakeY);
    }
    ctx.scale(F, F);
    // Jog in place while the camera scrolls, so he seems to keep up.
    drawStick(f.pose === 'idle' && st.camMoving ? 'walk' : f.pose, st.t);
    ctx.restore();
  }

  function drawText(text, x, y, size, color, alpha, sc) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.scale(sc, sc);
    ctx.font = 'bold ' + size + 'px Silkscreen, monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(4, size / 6);
    ctx.strokeStyle = INK;
    ctx.strokeText(text, 0, 0);
    ctx.fillStyle = color;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }

  function draw() {
    var dpr = window.devicePixelRatio || 1;
    if (Math.abs(window.scrollY - st.camY) > 0.5) scrollToY(st.camY);
    st.shakeX = st.shake > 0.3 ? rand(-st.shake, st.shake) : 0;
    st.shakeY = st.shake > 0.3 ? rand(-st.shake, st.shake) : 0;
    renderBall();
    renderFlying();
    renderWeapon();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawFighter();
    for (var k = 0; k < st.pops.length; k++) {
      var p = st.pops[k], u = p.t / p.life;
      drawText(p.text, p.x, p.y - u * 40, p.size, p.color, 1 - Math.max(0, u - 0.6) / 0.4, 0.6 + Math.min(u * 6, 1) * 0.5);
    }
    if (st.banner) drawText(st.banner, vw / 2, vh * 0.3, Math.min(44, vw / 14), '#fbfaf6', 1, 1);
    drawText('esc / click to skip', vw / 2, 64, 13, '#fbfaf6', 0.85, 1);
  }

  /* ------------------------------------------------------------ lifecycle */

  function resize() {
    var dpr = window.devicePixelRatio || 1;
    vw = window.innerWidth; vh = window.innerHeight;
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    if (st) st.cands.forEach(function (c) { if (!c.taken) measure(c); });
  }

  function frame(ts) {
    if (!st) return;
    // Advance by real elapsed time in small fixed steps, so a slow or
    // throttled tab plays the fight at normal speed instead of slow motion.
    var dt = lastTs ? Math.min((ts - lastTs) / 1000, 1) : 0;
    lastTs = ts;
    while (dt > 0 && st) {
      var h = Math.min(dt, 1 / 60);
      step(h);
      dt -= h;
    }
    if (!st) return; // step() may have ended the show
    draw();
    raf = window.requestAnimationFrame(frame);
  }

  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stop(); return; }
    // The fight drives the scroll; keep the keyboard from fighting it
    // (typing into a field is left alone).
    var tag = e.target && e.target.tagName;
    if (SCROLL_KEYS[e.key] && tag !== 'INPUT' && tag !== 'TEXTAREA') e.preventDefault();
  }
  function noScroll(e) { e.preventDefault(); }

  function buildDom() {
    overlay = div('lore-battle');
    overlay.setAttribute('role', 'img');
    overlay.setAttribute('aria-label', 'Cheat code battle: a rolling ball picks up pieces of this page and fights a stick figure. The ball wins, then the page puts itself back.');
    flyEl = div('lore-battle-fly', overlay);
    ballEl = div('lore-battle-ball', overlay);
    layerEl = div('lore-battle-layer', ballEl);
    coreEl = div('lore-battle-core', layerEl);
    faceEl = div('lore-battle-face', ballEl);
    pupils = [];
    ['l', 'r'].forEach(function (side) {
      var eye = div('lore-battle-eye lore-battle-eye--' + side, faceEl);
      pupils.push(div('lore-battle-pupil', eye));
      div('lore-battle-brow lore-battle-brow--' + side, faceEl);
    });
    canvas = document.createElement('canvas');
    overlay.appendChild(canvas);
    weaponEl = div('lore-battle-fly', overlay); // held weapons draw over the figure
    // Copies of page elements must never take focus or clicks.
    flyEl.setAttribute('inert', '');
    ballEl.setAttribute('inert', '');
    weaponEl.setAttribute('inert', '');
    overlay.addEventListener('click', stop);
    // Mounted on <html>, not <body>: the CRT boot animation transforms <body>,
    // which would also squash a fixed overlay inside it.
    document.documentElement.appendChild(overlay);
  }

  function start(opts) {
    if (st) return false;
    vw = window.innerWidth; vh = window.innerHeight;
    scrollX0 = window.scrollX; scrollY0 = window.scrollY;
    buildDom();
    ctx = canvas.getContext('2d');
    if (!ctx) { overlay.remove(); overlay = null; return false; }
    st = {
      t: 0, phase: 0, shake: 0, shakeX: 0, shakeY: 0, banner: null, gate: 2.2,
      camY: scrollY0, follow: false, camMoving: false,
      ball: { x: vw + 60, y: scrollY0 + groundY() - R0, r: R0, mass: R0 * R0, vx: -260, vy: 0, angle: 0, stuck: [] },
      fig: { x: -60, pose: 'walk', poseT: 0, lift: 0, jumpT: 0, attackT: 0, stuck: null },
      weapon: null,
      cands: [], hidden: [], flying: [], pops: [], later: [], buried: 0,
      target: null, retarget: 0,
      onEnd: opts && typeof opts.onEnd === 'function' ? opts.onEnd : null
    };
    st.fixed = findFixedRoots();
    st.cands = gather();
    st.script = buildScript();
    later(RESCAN_EVERY, function rescan() { refresh(); later(RESCAN_EVERY, rescan); });
    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('wheel', noScroll, { passive: false });
    window.addEventListener('touchmove', noScroll, { passive: false });
    window.addEventListener('keydown', onKey, true);
    lastTs = 0;
    raf = window.requestAnimationFrame(frame);
    return true;
  }

  function stop() {
    if (raf) window.cancelAnimationFrame(raf);
    raf = 0;
    window.removeEventListener('resize', resize);
    window.removeEventListener('wheel', noScroll, { passive: false });
    window.removeEventListener('touchmove', noScroll, { passive: false });
    window.removeEventListener('keydown', onKey, true);
    var onEnd = st && st.onEnd;
    if (st) {
      st.hidden.slice().forEach(function (rec) { unhide(rec, false); });
      if (Math.abs(window.scrollY - scrollY0) > 0.5) scrollToY(scrollY0);
    }
    if (overlay) overlay.remove();
    overlay = canvas = ctx = flyEl = ballEl = layerEl = coreEl = faceEl = weaponEl = null;
    pupils = [];
    st = null;
    if (onEnd) { try { onEnd(); } catch (e) { /* never let a caller break cleanup */ } }
  }

  window.LoreBattle = { start: start, stop: function () { stop(); }, running: function () { return !!st; } };
})();
