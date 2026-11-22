/* ==========================================================
   Charts — 纯手写 SVG，无第三方依赖，可离线
   ========================================================== */
(function (g) {
  'use strict';

  var PALETTE = ['#ff6a1a', '#1de3ff', '#a78bfa', '#2ee6a8', '#ffc247', '#ff4d6a', '#5b8cff', '#f472b6', '#38bdf8', '#d4a017'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function niceStep(raw) {
    if (raw <= 0) return 1;
    var mag = Math.pow(10, Math.floor(Math.log10(raw)));
    var n = raw / mag;
    var step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return step * mag;
  }

  function fmtAxis(v) {
    if (v >= 1000) return (v / 1000).toFixed(v % 1000 === 0 ? 0 : 1) + 'k';
    if (v < 10 && v % 1 !== 0) return v.toFixed(1);
    return String(Math.round(v));
  }

  /* 竖向柱状图 items: [{label, value}] */
  function bars(items, opt) {
    opt = opt || {};
    var W = Math.max(260, opt.w || 560), H = opt.height || 200;
    var P = { t: 24, r: 8, b: 26, l: 40 };
    var n = Math.max(1, items.length);
    var vals = items.map(function (i) { return i.value || 0; });
    var maxVal = Math.max.apply(null, vals.concat([1]));
    var step = niceStep(maxVal / 4);
    var max = Math.ceil(maxVal / step) * step;
    if (max <= 0) max = 1;
    var ticks = Math.round(max / step);
    var innerW = W - P.l - P.r;
    var innerH = H - P.t - P.b;
    var slot = innerW / n;
    var bw = Math.min(46, Math.max(4, slot * 0.58));
    var s = '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '">';

    // 网格
    for (var gi = 0; gi <= ticks; gi++) {
      var vy = P.t + innerH - (innerH * gi / ticks);
      s += '<line x1="' + P.l + '" y1="' + vy.toFixed(1) + '" x2="' + (W - P.r) + '" y2="' + vy.toFixed(1) +
        '" stroke="rgba(255,255,255,' + (gi === 0 ? .13 : .05) + ')" stroke-width="1"/>';
      s += '<text class="chart-txt" x="' + (P.l - 8) + '" y="' + (vy + 3.5).toFixed(1) + '" text-anchor="end">' +
        fmtAxis(step * gi) + '</text>';
    }

    var labelEvery = Math.ceil(n / (W < 430 ? 5 : 11));
    var labelIdx = [];
    for (var li = 0; li < n; li += labelEvery) labelIdx.push(li);
    var lastN = n - 1;
    if (labelIdx[labelIdx.length - 1] !== lastN) {
      if (lastN - labelIdx[labelIdx.length - 1] < labelEvery * 0.8) labelIdx.pop();
      labelIdx.push(lastN);
    }
    var labelSet = {};
    labelIdx.forEach(function (i) { labelSet[i] = 1; });

    items.forEach(function (it, i) {
      var v = it.value || 0;
      var h = max > 0 ? (v / max) * innerH : 0;
      if (v > 0 && h < 2) h = 2;
      var x = P.l + slot * i + (slot - bw) / 2;
      var y = P.t + innerH - h;
      var gid = 'bg' + i + '_' + Math.random().toString(36).slice(2, 6);
      var isLast = i >= n - Math.max(3, Math.ceil(n * 0.12));
      s += '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="' + (isLast ? '#ff9350' : '#ff6a1a') + '" stop-opacity="' + (v > 0 ? .95 : .2) + '"/>' +
        '<stop offset="100%" stop-color="#ff5b1a" stop-opacity="' + (v > 0 ? .32 : .06) + '"/>' +
        '</linearGradient></defs>';
      s += '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(h, 1).toFixed(1) +
        '" rx="' + Math.min(4, bw / 2).toFixed(1) + '" fill="url(#' + gid + ')"/>';
      if (v > 0 && n <= 16 && slot >= 34) {
        s += '<text class="chart-txt-v" x="' + (x + bw / 2).toFixed(1) + '" y="' + (y - 7).toFixed(1) +
          '" text-anchor="middle" fill="#9aa7ba">' + (v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v) + '</text>';
      }
      if (labelSet[i]) {
        s += '<text class="chart-txt" x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' +
          esc(it.label) + '</text>';
      }
    });

    s += '</svg>';
    return s;
  }

  function arcPath(cx, cy, R, r, a0, a1) {
    var pt = function (a, rad) { return [(cx + rad * Math.cos(a)).toFixed(2), (cy + rad * Math.sin(a)).toFixed(2)]; };
    var large = (a1 - a0) > Math.PI ? 1 : 0;
    var p0 = pt(a0, R), p1 = pt(a1, R), p2 = pt(a1, r), p3 = pt(a0, r);
    return 'M' + p0[0] + ' ' + p0[1] + ' A' + R + ' ' + R + ' 0 ' + large + ' 1 ' + p1[0] + ' ' + p1[1] +
      ' L' + p2[0] + ' ' + p2[1] + ' A' + r + ' ' + r + ' 0 ' + large + ' 0 ' + p3[0] + ' ' + p3[1] + ' Z';
  }

  /* 环形图 items: [{label, value, color}] */
  function donut(items, opt) {
    opt = opt || {};
    var size = opt.size || 190;
    var cx = size / 2, cy = size / 2, R = size / 2 - 3, r = R * 0.635;
    var total = items.reduce(function (a, b) { return a + (b.value || 0); }, 0);
    var s = '<svg class="chart" viewBox="0 0 ' + size + ' ' + size + '" style="max-width:' + size + 'px;margin:0 auto">';

    s += '<circle cx="' + cx + '" cy="' + cy + '" r="' + ((R + r) / 2) + '" fill="none" stroke="rgba(255,255,255,.05)" stroke-width="' + (R - r) + '"/>';

    if (total <= 0) {
      s += '<text x="' + cx + '" y="' + (cy + 4) + '" text-anchor="middle" class="chart-txt" style="font-size:12px">暂无数据</text>';
      s += '</svg>';
      return s;
    }

    var a = -Math.PI / 2;
    items.forEach(function (it, i) {
      var v = it.value || 0;
      if (v <= 0) return;
      var sweep = (v / total) * Math.PI * 2;
      var gapA = Math.min(0.035, sweep * 0.12);
      var a0 = a + gapA / 2, a1 = a + sweep - gapA / 2;
      if (a1 - a0 < 0.001) a1 = a0 + 0.001;
      var color = it.color || PALETTE[i % PALETTE.length];
      s += '<path d="' + arcPath(cx, cy, R, r, a0, a1) + '" fill="' + color + '" opacity=".92"/>';
      a += sweep;
    });

    s += '<text x="' + cx + '" y="' + (cy - 2) + '" text-anchor="middle" class="chart-val">' +
      (opt.centerValue != null ? esc(opt.centerValue) : total) + '</text>';
    s += '<text x="' + cx + '" y="' + (cy + 15) + '" text-anchor="middle" class="chart-txt" style="font-size:10.5px">' +
      esc(opt.centerLabel || '合计') + '</text>';
    s += '</svg>';
    return s;
  }

  /* 迷你走势（sparkline 面积图） */
  function spark(values, opt) {
    opt = opt || {};
    var W = 700, H = opt.height || 60;
    var max = Math.max.apply(null, values.concat([1]));
    var n = Math.max(1, values.length - 1);
    var pts = values.map(function (v, i) {
      return [(i / n * W).toFixed(1), (H - (v / max) * (H - 6) - 3).toFixed(1)];
    });
    var line = 'M' + pts.map(function (p) { return p[0] + ' ' + p[1]; }).join(' L');
    var area = line + ' L' + W + ' ' + H + ' L0 ' + H + ' Z';
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" style="height:' + H + 'px">' +
      '<defs><linearGradient id="spk" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#ff6a1a" stop-opacity=".38"/><stop offset="100%" stop-color="#ff6a1a" stop-opacity="0"/></linearGradient></defs>' +
      '<path d="' + area + '" fill="url(#spk)"/>' +
      '<path d="' + line + '" fill="none" stroke="#ff8a45" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>' +
      '</svg>';
  }

  g.Charts = { bars: bars, donut: donut, spark: spark, palette: PALETTE, esc: esc };
})(window);
