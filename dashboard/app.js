// Token Launch Radar v3 — dashboard logic (no network, no framework).
//
// Reads window.RADAR_DATA (written by main.ts from the same board.json) and
// renders: a quadrant scatter (implied value vs launch readiness), a sortable
// and filterable board, and a detail view for every protocol with the model's
// factor breakdown and its farm plan.
//
// Deep links, used by the screenshots and by readers:
//   #detail=<slug>            open one protocol's detail view
//   #filter=category:<name>   filter the board to one category
//   #filter=watchlist         show the 40-protocol watchlist only
(function () {
  'use strict';
  var DATA = window.RADAR_DATA || { meta: {}, rows: [] };
  var ROWS = DATA.rows || [];
  var META = DATA.meta || {};
  var PAGE_SIZE = 50;

  var state = { q: '', cat: '', chain: '', watch: false, sort: 'implied', page: 0 };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmtUsd(v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'K';
    return '$' + v;
  }
  function fmtPct(v) {
    // change_7d is already in per cent in the snapshot: -5.7 means -5.7%.
    if (v === null || v === undefined) return '—';
    var p = v.toFixed(1) + '%';
    return v > 0 ? '+' + p : p;
  }
  function pctClass(v) {
    if (v === null || v === undefined) return '';
    return v > 0 ? 'up' : v < 0 ? 'down' : '';
  }

  // ---- header meta -------------------------------------------------------
  var top = ROWS[0];
  $('meta').innerHTML =
    '<b>' + ROWS.length + '</b> pre-token protocols &nbsp;·&nbsp; <b>' + (META.watchlist_count || 0) + '</b> on the watchlist<br>' +
    'Snapshot ' + esc(META.as_of || '') + ' &nbsp;·&nbsp; floor ' + fmtUsd(META.floor_usd || 0) + '<br>' +
    'Top pick: <b>' + esc(top ? top.name : '') + '</b> at ' + fmtUsd(top ? top.implied_value_usd : 0) + ' implied';

  // ---- filter options ----------------------------------------------------
  var cats = {};
  var chains = {};
  ROWS.forEach(function (r) {
    if (r.category) cats[r.category] = true;
    (r.chains || []).forEach(function (c) { chains[c] = true; });
  });
  Object.keys(cats).sort().forEach(function (c) {
    var o = document.createElement('option'); o.value = c; o.textContent = c; $('cat').appendChild(o);
  });
  Object.keys(chains).sort().forEach(function (c) {
    var o = document.createElement('option'); o.value = c; o.textContent = c; $('chain').appendChild(o);
  });

  // ---- filtering and sorting ---------------------------------------------
  function filtered() {
    var q = state.q.trim().toLowerCase();
    var list = ROWS.filter(function (r) {
      if (state.watch && !r.on_watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var key = state.sort;
    list.sort(function (a, b) {
      if (key === 'readiness') return b.readiness - a.readiness || b.implied_value_usd - a.implied_value_usd;
      if (key === 'tvl') return b.tvl_usd - a.tvl_usd;
      if (key === 'growth') return (b.change_7d || 0) - (a.change_7d || 0);
      if (key === 'rank') return a.rank - b.rank;
      return b.implied_value_usd - a.implied_value_usd;
    });
    return list;
  }

  // ---- quadrant scatter ---------------------------------------------------
  function renderScatter(list) {
    var W = 960, H = 430, PL = 74, PR = 16, PT = 14, PB = 36;
    var vals = ROWS.map(function (r) { return Math.log10(Math.max(r.implied_value_usd, 1)); });
    var lo = Math.floor(Math.min.apply(null, vals));
    var hi = Math.ceil(Math.max.apply(null, vals));
    function x(r) { return PL + (r.readiness / 100) * (W - PL - PR); }
    function y(r) {
      return PT + (1 - (Math.log10(Math.max(r.implied_value_usd, 1)) - lo) / (hi - lo)) * (H - PT - PB);
    }
    function rad(r) { return 3 + Math.min(9, Math.log10(Math.max(r.tvl_usd, 1)) - 6); }
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Quadrant of implied value against launch readiness">';
    var gi;
    for (gi = 0; gi <= 4; gi++) {
      var gx = PL + (gi / 4) * (W - PL - PR);
      s += '<line class="grid" x1="' + gx + '" y1="' + PT + '" x2="' + gx + '" y2="' + (H - PB) + '"/>';
      s += '<text class="lbl" x="' + gx + '" y="' + (H - PB + 18) + '" text-anchor="middle">' + (gi * 25) + '</text>';
    }
    for (gi = lo; gi <= hi; gi++) {
      var gy = PT + (1 - (gi - lo) / (hi - lo)) * (H - PT - PB);
      s += '<line class="grid" x1="' + PL + '" y1="' + gy + '" x2="' + (W - PR) + '" y2="' + gy + '"/>';
      s += '<text class="lbl" x="' + (PL - 8) + '" y="' + (gy + 4) + '" text-anchor="end">$1e' + gi + '</text>';
    }
    s += '<text class="lbl" x="' + ((W - PL - PR) / 2 + PL) + '" y="' + (H - 4) + '" text-anchor="middle">launch readiness (0–100)</text>';
    s += '<text class="lbl" x="14" y="' + ((H - PT - PB) / 2 + PT) + '" transform="rotate(-90 14 ' + ((H - PT - PB) / 2 + PT) + ')" text-anchor="middle">implied value (log scale)</text>';
    var shown = list.length > 220 ? list.slice(0, 220) : list;
    shown.forEach(function (r) {
      var fill = r.on_watchlist ? '#f5b942' : '#2dd4bf';
      s += '<circle class="dot" data-slug="' + esc(r.slug) + '" cx="' + x(r).toFixed(1) + '" cy="' + y(r).toFixed(1) +
        '" r="' + rad(r).toFixed(1) + '" fill="' + fill + '"><title>' + esc(r.name) + ' — ' + fmtUsd(r.implied_value_usd) +
        ' implied, readiness ' + r.readiness + '</title></circle>';
    });
    // Per-rank label offsets: the top four dots sit within a few pixels of
    // each other, so each label gets its own corner and never overlaps another.
    var LABEL_SPOT = [
      { dx: 8, dy: -6, anchor: 'start' },
      { dx: 8, dy: 16, anchor: 'start' },
      { dx: -8, dy: -26, anchor: 'end' },
      { dx: 8, dy: 32, anchor: 'start' },
      { dx: -8, dy: 16, anchor: 'end' },
    ];
    // Only label a top rank when its dot is actually in the filtered view.
    var shownSlugs = {};
    shown.forEach(function (r) { shownSlugs[r.slug] = true; });
    ROWS.slice(0, 5).forEach(function (r, i) {
      if (!shownSlugs[r.slug]) return;
      var spot = LABEL_SPOT[i] || { dx: 8, dy: -6, anchor: 'start' };
      s += '<text class="tag" text-anchor="' + spot.anchor + '" x="' + (x(r) + spot.dx).toFixed(1) +
        '" y="' + (y(r) + spot.dy).toFixed(1) + '">#' + r.rank + ' ' + esc(r.name) + '</text>';
    });
    s += '</svg>';
    $('scatter').innerHTML = s;
    var dots = $('scatter').querySelectorAll('.dot');
    dots.forEach(function (d) {
      d.addEventListener('click', function () { openDetail(d.getAttribute('data-slug')); });
    });
  }

  // ---- board table ---------------------------------------------------------
  function renderTable(list) {
    var pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    if (state.page >= pages) state.page = pages - 1;
    if (state.page < 0) state.page = 0;
    var slice = list.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE);
    var html = '';
    slice.forEach(function (r) {
      html += '<tr data-slug="' + esc(r.slug) + '"><td class="num">#' + r.rank + '</td>' +
        '<td class="name">' + esc(r.name) + (r.on_watchlist ? '<span class="wl">● watchlist</span>' : '') + '</td>' +
        '<td class="cat">' + esc(r.category || '—') + '</td>' +
        '<td class="cat">' + esc((r.chains || []).slice(0, 3).join(', ')) + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="num ' + pctClass(r.change_7d) + '">' + fmtPct(r.change_7d) + '</td>' +
        '<td class="num"><b>' + fmtUsd(r.implied_value_usd) + '</b></td>' +
        '<td><span class="bar"><i style="width:' + r.readiness + '%"></i></span>' + r.readiness + '</td></tr>';
    });
    $('rows').innerHTML = html || '<tr><td colspan="8">No protocols match this filter.</td></tr>';
    $('rows').querySelectorAll('tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () { openDetail(tr.getAttribute('data-slug')); });
    });
    $('count').textContent = list.length + ' of ' + ROWS.length + ' protocols';
    $('pageinfo').textContent = 'Page ' + (state.page + 1) + ' of ' + pages;
    $('prev').disabled = state.page === 0;
    $('next').disabled = state.page >= pages - 1;
  }

  // ---- detail view ---------------------------------------------------------
  function openDetail(slug) {
    var r = null;
    ROWS.forEach(function (row) { if (row.slug === slug) r = row; });
    if (!r) return;
    // change_7d is in per cent in the snapshot, so divide by 100 here.
    var growth = r.change_7d === null ? 0 : Math.min(0.5, Math.max(-0.5, r.change_7d / 100));
    var growthF = (1 + 0.5 * growth).toFixed(2);
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    $('detail-body').innerHTML =
      '<h2>' + esc(r.name) + '</h2>' +
      '<p>Rank #' + r.rank + ' of ' + ROWS.length + (r.on_watchlist ? ' · on the watchlist' : ' · below the floor, found by the radar') + '</p>' +
      '<div class="kv">' +
      '<div><b>Implied value</b>' + fmtUsd(r.implied_value_usd) + '</div>' +
      '<div><b>Readiness</b>' + r.readiness + ' / 100</div>' +
      '<div><b>TVL</b>' + fmtUsd(r.tvl_usd) + '</div>' +
      '<div><b>7-day change</b>' + fmtPct(r.change_7d) + '</div>' +
      '<div><b>Category</b>' + esc(r.category || '—') + '</div>' +
      '<div><b>Chains</b>' + esc((r.chains || []).join(', ')) + '</div>' +
      '<div><b>Tracked since</b>' + esc(r.listed_at || 'not reported') + '</div>' +
      '<div><b>Peer multiple</b>' + r.peer_multiple.toFixed(3) + '× ' + esc(r.category || 'peers') + '</div>' +
      '</div>' +
      '<h3>How the value is built</h3>' +
      '<p class="formula">TVL ' + fmtUsd(r.tvl_usd) + ' × peer multiple ' + r.peer_multiple.toFixed(3) +
      ' × growth factor ' + growthF + ' × tenure × breadth = <b>' + fmtUsd(r.implied_value_usd) + '</b>.<br>' +
      'The multiple is the median market-cap / TVL of tokenised ' + esc(r.category || '') +
      ' protocols; tenure and breadth come from the listing date and the chain count above. ' +
      'This protocol records no token in the snapshot — that is not proof it has none.</p>' +
      '<h3>Farm plan — what to do, what it costs, how long it takes</h3>' +
      '<ol>' + steps + '</ol>';
    $('detail').hidden = false;
    if (window.location.hash.indexOf('detail=') < 0) {
      try { window.history.replaceState(null, '', '#detail=' + r.slug); } catch (e) { /* hash only */ }
    }
  }
  function closeDetail() {
    $('detail').hidden = true;
    try { window.history.replaceState(null, '', window.location.pathname); } catch (e) { /* hash only */ }
  }
  $('close').addEventListener('click', closeDetail);

  // ---- controls ------------------------------------------------------------
  function rerender() {
    var list = filtered();
    renderScatter(list);
    renderTable(list);
  }
  $('q').addEventListener('input', function () { state.q = $('q').value; state.page = 0; rerender(); });
  $('cat').addEventListener('change', function () { state.cat = $('cat').value; state.page = 0; rerender(); });
  $('chain').addEventListener('change', function () { state.chain = $('chain').value; state.page = 0; rerender(); });
  $('watch').addEventListener('change', function () { state.watch = $('watch').checked; state.page = 0; rerender(); });
  $('sort').addEventListener('change', function () { state.sort = $('sort').value; state.page = 0; rerender(); });
  $('prev').addEventListener('click', function () { state.page--; rerender(); });
  $('next').addEventListener('click', function () { state.page++; rerender(); });
  document.querySelectorAll('th[data-sort]').forEach(function (th) {
    th.addEventListener('click', function () {
      var key = th.getAttribute('data-sort');
      state.sort = key === 'rank' ? 'rank' : key;
      state.page = 0;
      rerender();
    });
  });

  // ---- deep links ----------------------------------------------------------
  function applyHash() {
    var hash = window.location.hash || '';
    var m = hash.match(/detail=([^&]+)/);
    if (m) { openDetail(decodeURIComponent(m[1])); return; }
    var f = hash.match(/filter=([^&]+)/);
    if (f) {
      var value = decodeURIComponent(f[1]);
      if (value === 'watchlist') { state.watch = true; $('watch').checked = true; }
      else if (value.indexOf('category:') === 0) {
        state.cat = value.slice('category:'.length);
        $('cat').value = state.cat;
      }
      // The filter changes state after the first render, so render again.
      state.page = 0;
      rerender();
    }
  }

  rerender();
  applyHash();
})();
