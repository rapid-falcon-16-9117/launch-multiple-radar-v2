// Launch Multiple Radar v2 — the board page. Everything it shows comes from
// window.RADAR (data.js, written by main.ts from the same board the gate
// checks): no network, no framework, no state beyond the URL hash.
// The hash drives the three views the entry hands in: #<slug> opens that
// protocol's detail, #watchlist filters to the watchlist, #cat=<category>
// filters to one category, #top25 shows the top 25 by implied value.

(function () {
  'use strict';
  var DATA = window.RADAR;
  var rows = DATA.rows;
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    stats: $('stats'), ledger: $('ledger'), multrows: $('multrows'),
    q: $('q'), cat: $('cat'), chain: $('chain'), sort: $('sort'), watch: $('watch'),
    count: $('count'), tbody: $('rows'), empty: $('empty'), detail: $('detail'),
    asof: $('asof'), scanned: $('scanned')
  };

  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n;
  }
  function moneyFull(n) { return '$' + n.toLocaleString('en-US'); }
  function pct(x) {
    if (x === null || x === undefined) return '<span class="flat">—</span>';
    var v = x.toFixed(1);
    var cls = x > 0.05 ? 'pos' : x < -0.05 ? 'neg' : 'flat';
    return '<span class="' + cls + '">' + (x > 0 ? '+' : '') + v + '%</span>';
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* — masthead stats, ledger strip and the learned multiples — */
  var watchCount = rows.filter(function (r) { return r.watchlist; }).length;
  var versionedCount = rows.filter(function (r) { return r.versioned; }).length;
  var totalImplied = rows.reduce(function (n, r) { return n + r.implied_value_usd; }, 0);
  els.stats.innerHTML =
    '<div><dt>Protocols scanned</dt><dd>' + DATA.total_protocols + '</dd></div>' +
    '<div><dt>Record no token</dt><dd>' + DATA.pre_token + '</dd></div>' +
    '<div><dt>On the board</dt><dd>' + DATA.board_size + '</dd></div>' +
    '<div><dt>Median multiple</dt><dd>' + DATA.global_multiple.toFixed(2) + '×</dd></div>' +
    '<div><dt>Board value</dt><dd>' + money(totalImplied) + '</dd></div>';
  els.ledger.innerHTML =
    '<span>Watchlist covered <b>' + watchCount + ' / ' + watchCount + '</b></span>' +
    '<span>Set aside as wrapped / staked / bridged / CEX <b>' + DATA.excluded + '</b></span>' +
    '<span>Versioned releases on the board <b>' + versionedCount + '</b></span>' +
    '<span>Model <b>' + esc(DATA.model_version) + '</b></span>' +
    '<span>Snapshot <b>' + esc(DATA.as_of) + '</b> · floor <b>' + moneyFull(DATA.floor_usd) + '</b></span>';
  els.asof.textContent = DATA.as_of;
  els.scanned.textContent = DATA.trading + ' protocols already trade and are set aside; the ' +
    DATA.board_size + ' below record no token, with the full watchlist of ' + watchCount + ' included';

  var mults = Object.keys(DATA.category_multiples).map(function (k) {
    return [k, DATA.category_multiples[k]];
  }).sort(function (a, b) { return b[1].multiple - a[1].multiple; });
  els.multrows.innerHTML = mults.map(function (m) {
    return '<tr><td>' + esc(m[0]) + '</td><td class="num"><b>' + m[1].multiple.toFixed(2) + '×</b></td>' +
      '<td class="num">' + m[1].raw_median.toFixed(2) + '×</td>' +
      '<td class="num">' + m[1].samples + '</td></tr>';
  }).join('');

  /* — filter option lists, built from the data itself — */
  var cats = {}, chains = {};
  rows.forEach(function (r) {
    if (r.category) cats[r.category] = 1;
    r.chains.forEach(function (c) { chains[c] = 1; });
  });
  Object.keys(cats).sort().forEach(function (c) {
    var o = document.createElement('option'); o.value = c; o.textContent = c; els.cat.appendChild(o);
  });
  Object.keys(chains).sort().forEach(function (c) {
    var o = document.createElement('option'); o.value = c; o.textContent = c; els.chain.appendChild(o);
  });

  var selected = null;
  var limit = 0; // 0 = no limit; presets set 25

  function sortKey(mode) {
    return {
      rank: function (r) { return -r.implied_value_usd; },
      name: function (r) { return r.name.toLowerCase(); },
      tvl: function (r) { return -r.tvl_usd; },
      change: function (r) { return -(r.change_7d === null ? -Infinity : r.change_7d); },
      multiple: function (r) { return -r.multiple; },
      age: function (r) { return -(r.age_days === null ? -1 : r.age_days); },
      pertvl: function (r) { return -r.implied_per_tvl; }
    }[mode] || function (r) { return -r.implied_value_usd; };
  }

  function visible() {
    var q = els.q.value.trim().toLowerCase();
    var cat = els.cat.value, chain = els.chain.value, watchOnly = els.watch.checked;
    var out = rows.filter(function (r) {
      if (watchOnly && !r.watchlist) return false;
      if (cat && r.category !== cat) return false;
      if (chain && r.chains.indexOf(chain) < 0) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0) return false;
      return true;
    });
    var key = sortKey(els.sort.value);
    out.sort(function (a, b) {
      var ka = key(a), kb = key(b);
      if (typeof ka === 'string') return ka < kb ? -1 : ka > kb ? 1 : a.rank - b.rank;
      return ka - kb || a.rank - b.rank;
    });
    if (limit > 0) out = out.slice(0, limit);
    return out;
  }

  function render() {
    var list = visible();
    els.count.textContent = 'Showing ' + list.length + ' of ' + rows.length + ' priced protocols';
    els.empty.hidden = list.length > 0;
    var maxRatio = 0;
    rows.forEach(function (r) { if (r.implied_per_tvl > maxRatio) maxRatio = r.implied_per_tvl; });
    els.tbody.innerHTML = list.map(function (r) {
      var w = Math.max(2, Math.round((r.implied_per_tvl / maxRatio) * 100));
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === selected ? ' class="selected"' : '') + '>' +
        '<td class="num rank' + (r.rank <= 3 ? ' top' : '') + '">' + r.rank + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' +
        (r.watchlist ? '<span class="badge">WATCHLIST</span>' : '') +
        (r.versioned ? '<span class="vbadge">VERSIONED</span>' : '') +
        '<span class="pslug">' + esc(r.slug) + '</span></td>' +
        '<td class="cat">' + esc(r.category || '—') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + r.multiple.toFixed(2) + '×</td>' +
        '<td class="num implied">' + money(r.implied_value_usd) + '</td>' +
        '<td class="bar-cell"><div class="bar"><i style="width:' + w + '%"></i></div>' +
        '<span class="bar-label">' + r.implied_per_tvl.toFixed(2) + '× TVL</span></td></tr>';
    }).join('');
    Array.prototype.forEach.call(els.tbody.querySelectorAll('tr'), function (tr) {
      tr.addEventListener('click', function () { select(tr.getAttribute('data-slug'), true); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('th.sortable'), function (th) {
      th.classList.toggle('sorted', th.getAttribute('data-sort') === els.sort.value);
    });
  }

  function partRow(label, source, value) {
    return '<li><span>' + label + '<span class="src">' + source + '</span></span><b>' + value + '</b></li>';
  }

  function select(slug, pushHash) {
    var r = bySlug[slug];
    if (!r) return;
    selected = slug;
    if (pushHash) window.history.replaceState(null, '', '#' + slug);
    Array.prototype.forEach.call(els.tbody.querySelectorAll('tr'), function (tr) {
      tr.classList.toggle('selected', tr.getAttribute('data-slug') === slug);
    });
    var p = r.score_parts;
    var age = r.age_days === null ? 'not recorded' :
      r.age_days >= 365 ? (r.age_days / 365).toFixed(1) + ' years' : r.age_days + ' days';
    var changeSrc = r.change_prior ? 'snapshot change_7d missing — category median used' : 'snapshot change_7d, per cent';
    var ageSrc = r.age_prior ? 'snapshot listed_at missing — category median age used' : 'snapshot listed_at vs as_of';
    els.detail.innerHTML =
      '<h3>' + esc(r.name) + (r.watchlist ? '<span class="badge">WATCHLIST</span>' : '') +
      (r.versioned ? '<span class="vbadge">VERSIONED</span>' : '') + '</h3>' +
      '<span class="dslug">' + esc(r.slug) + ' · rank #' + r.rank + ' of ' + rows.length + '</span>' +
      '<p class="verdict">If ' + esc(r.name) + ' launched a token at the price its trading peers command, ' +
      'the launch would be worth <b>' + moneyFull(r.implied_value_usd) + '</b> — ' +
      r.implied_per_tvl.toFixed(2) + '× its current TVL.</p>' +
      (r.versioned ? '<p class="note">Versioned release: DefiLlama tracks this as its own protocol with its own TVL; no unversioned release of it exists in the snapshot, so it is priced once, on its own figures.</p>' : '') +
      '<dl class="dstats">' +
      '<div><dt>TVL</dt><dd>' + moneyFull(r.tvl_usd) + '</dd></div>' +
      '<div><dt>7-day change</dt><dd>' + (r.change_7d === null ? '—' : r.change_7d.toFixed(1) + '%') + '</dd></div>' +
      '<div><dt>Category</dt><dd>' + esc(r.category || '—') + '</dd></div>' +
      '<div><dt>Chains</dt><dd>' + esc(r.chains.join(', ') || '—') + '</dd></div>' +
      '<div><dt>Age, no token</dt><dd>' + age + '</dd></div>' +
      '<div><dt>Category multiple</dt><dd>' + r.multiple.toFixed(2) + '× · n=' + r.multiple_samples + '</dd></div>' +
      '</dl>' +
      '<ul class="parts">' +
      partRow('Base — TVL × multiple', 'snapshot tvl_usd × learned ' + esc(r.category || 'uncategorised') + ' multiple', moneyFull(Math.round(p.base))) +
      partRow('Momentum (7d TVL)', changeSrc, '× ' + p.momentum.toFixed(3)) +
      partRow('Maturity (age, no token)', ageSrc, '× ' + p.maturity.toFixed(3)) +
      partRow('Reach (chains)', 'snapshot chains: ' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's'), '× ' + p.reach.toFixed(3)) +
      '<li class="total"><span>Implied launch value</span><b>' + moneyFull(r.implied_value_usd) + '</b></li>' +
      '</ul>' +
      '<h4>Farm plan — before any launch</h4>' +
      '<ol class="steps">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
  }

  function setPreset(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.presets button'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-preset') === name);
    });
    limit = 0;
    if (name === 'all') { els.watch.checked = false; els.sort.value = 'rank'; }
    if (name === 'watchlist') { els.watch.checked = true; els.sort.value = 'rank'; }
    if (name === 'top25') { els.watch.checked = false; els.sort.value = 'rank'; limit = 25; }
    if (name === 'movers') { els.watch.checked = false; els.sort.value = 'change'; }
    render();
  }
  Array.prototype.forEach.call(document.querySelectorAll('.presets button'), function (b) {
    b.addEventListener('click', function () { setPreset(b.getAttribute('data-preset')); });
  });

  Array.prototype.forEach.call(document.querySelectorAll('th.sortable'), function (th) {
    th.addEventListener('click', function () {
      var mode = th.getAttribute('data-sort');
      if (mode === 'name') { els.sort.value = 'rank'; render(); return; }
      els.sort.value = mode;
      limit = 0;
      render();
    });
  });

  ['input', 'change'].forEach(function (ev) {
    els.q.addEventListener(ev, render);
    els.cat.addEventListener(ev, render);
    els.chain.addEventListener(ev, render);
    els.sort.addEventListener(ev, function () { limit = 0; render(); });
    els.watch.addEventListener(ev, render);
  });

  /* — the hash opens one of the three handed-in views — */
  var hash = window.location.hash.replace(/^#/, '');
  if (hash === 'watchlist') {
    els.watch.checked = true;
  } else if (hash.indexOf('cat=') === 0) {
    els.cat.value = decodeURIComponent(hash.slice(4));
  } else if (hash === 'top25') {
    limit = 25;
  }
  render();
  var fromHash = window.location.hash.replace(/^#/, '');
  select(bySlug[fromHash] ? fromHash : rows[0].slug, false);
})();
