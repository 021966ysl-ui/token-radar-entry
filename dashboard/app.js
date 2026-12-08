// Fathom's page. Every implied value is recomputed by explain() from dashboard/logic.js,
// the same function that writes board.json. Farm steps are farmSteps() from that file.
// Nothing is fetched. The hash selects the board, a protocol, the live market, or the fit.

import { explain, farmSteps, planFacts } from './logic.js';

const DATA = window.RADAR;
const root = document.getElementById('main');

function money(n) {
  if (n == null || !Number.isFinite(n)) return 'n/a';
  const sign = n < 0 ? '-' : '';
  const v = Math.abs(n);
  if (v >= 1e9) return `${sign}$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${sign}$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${sign}$${(v / 1e3).toFixed(1)}K`;
  if (v >= 100) return `${sign}$${Math.round(v)}`;
  if (v >= 1) return `${sign}$${v.toFixed(2).replace(/\.00$/, '')}`;
  return `${sign}$${v.toFixed(2)}`;
}

function pct(n) {
  if (n == null || !Number.isFinite(n)) return 'n/a';
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
}

function ageLabel(days) {
  if (days == null) return 'unlisted';
  if (days >= 365) return `${(days / 365).toFixed(1)}y`;
  return `${days}d`;
}

function el(tag, attrs, kids) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, String(value));
    }
  }
  const append = (kid) => {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(append); return; }
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  };
  (kids || []).forEach(append);
  return node;
}

function load() {
  const raw = location.hash.replace(/^#/, '');
  const cut = raw.indexOf('?');
  const path = decodeURIComponent(cut === -1 ? raw : raw.slice(0, cut)) || 'board';
  const params = new URLSearchParams(cut === -1 ? '' : raw.slice(cut + 1));
  const next = {
    view: 'board',
    slug: null,
    q: params.get('q') || '',
    cat: params.get('cat') || 'all',
    chain: params.get('chain') || 'all',
    seg: params.get('seg') || 'all',
    sort: params.get('sort') || 'rank',
    dir: params.get('dir') === '-1' ? -1 : 1,
    keepSearch: false,
  };
  if (path === 'live' || path === 'fit' || path === 'board') next.view = path;
  else if (path.startsWith('p/')) {
    next.view = 'detail';
    next.slug = decodeURIComponent(path.slice(2));
  }
  return next;
}

const state = load();

function save() {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.cat !== 'all') params.set('cat', state.cat);
  if (state.chain !== 'all') params.set('chain', state.chain);
  if (state.seg !== 'all') params.set('seg', state.seg);
  if (state.sort !== 'rank') params.set('sort', state.sort);
  if (state.dir !== 1) params.set('dir', String(state.dir));
  const path = state.view === 'detail' ? `p/${encodeURIComponent(state.slug)}` : state.view;
  const query = params.toString();
  const next = `#${path}${query ? `?${query}` : ''}`;
  if (location.hash !== next) history.replaceState(null, '', next);
}

function go(view, slug) {
  state.view = view;
  state.slug = slug || null;
  save();
  render();
}

function categories() {
  const set = new Set(DATA.rows.map((row) => row.category || '__none'));
  return [...set].sort((a, b) => a.localeCompare(b));
}

function chains() {
  const set = new Set();
  for (const row of DATA.rows) for (const chain of row.chains) set.add(chain);
  return [...set].sort((a, b) => a.localeCompare(b));
}

function catLabel(key) {
  return key === '__none' ? 'Uncategorized' : key;
}

function matches(row) {
  if (state.cat !== 'all' && (row.category || '__none') !== state.cat) return false;
  if (state.chain !== 'all' && !row.chains.includes(state.chain)) return false;
  if (state.seg === 'watch' && !row.on_watchlist) return false;
  if (state.seg === 'early' && row.on_watchlist) return false;
  if (!state.q) return true;
  const hay = `${row.name} ${row.slug} ${row.category || ''} ${row.chains.join(' ')}`.toLowerCase();
  return hay.includes(state.q.trim().toLowerCase());
}

function sortValue(row, key) {
  if (key === 'name') return row.name.toLowerCase();
  if (key === 'tvl') return row.tvl_usd;
  if (key === 'change') return row.change_7d == null ? -1e12 : row.change_7d;
  if (key === 'age') {
    const age = explain(row, DATA.fit).age_days;
    return age == null ? -1 : age;
  }
  if (key === 'implied') return row.implied_value_usd;
  return row.rank;
}

function sorted(rows) {
  const dir = state.dir;
  const key = state.sort;
  return [...rows].sort((a, b) => {
    const av = sortValue(a, key);
    const bv = sortValue(b, key);
    if (av < bv) return -1 * dir;
    if (av > bv) return 1 * dir;
    return a.rank - b.rank;
  });
}

function formulaLine() {
  const fit = DATA.fit;
  const age = fit.age_power < 0 ? fit.age_power.toFixed(2) : `+${fit.age_power.toFixed(2)}`;
  return `ln(value) = ${fit.alpha.toFixed(3)} + ${fit.beta_tvl.toFixed(3)} ln(TVL) + κ + (${age}) ln(age/${fit.age_impute_days}) + ${fit.growth_weight.toFixed(2)} g+`;
}

function header() {
  const view = state.view === 'detail' ? 'board' : state.view;
  const tab = (id, label) => el('button', {
    type: 'button',
    text: label,
    'aria-pressed': view === id ? 'true' : 'false',
    onclick: () => go(id),
  });
  return el('header', { class: 'topbar' }, [
    el('div', { class: 'brand' }, [
      el('i', { class: 'mark', 'aria-hidden': 'true' }),
      el('div', null, [
        el('p', { class: 'kicker' }, [el('span', { text: 'Fathom' }), ' radar']),
        el('p', { class: 'tagline', text: `Protocols that record no token, as of ${DATA.as_of}` }),
      ]),
    ]),
    el('nav', { class: 'tabs', 'aria-label': 'Views' }, [
      tab('board', 'Board'),
      tab('live', 'Live tokens'),
      tab('fit', 'Fit'),
    ]),
  ]);
}

function chips() {
  const fit = DATA.fit;
  const chip = (text) => el('span', { class: 'chip' }, [text]);
  return el('div', { class: 'chips' }, [
    chip(['5-fold R² ', el('b', { text: fit.r2_oof.toFixed(3) })]),
    chip(['half-split R² ', el('b', { text: fit.r2_half.toFixed(3) })]),
    chip(['MdAPE ', el('b', { text: `${(fit.mdape_oof * 100).toFixed(0)}%` })]),
    chip(['β ', el('b', { text: fit.beta_tvl.toFixed(3) })]),
    chip([`${fit.peer_count} peers`]),
  ]);
}

function controls(shown, total, noun) {
  const field = (label, node) => el('label', { class: 'field' }, [el('span', { text: label }), node]);
  const options = (items, current, allLabel) => [
    el('option', { value: 'all', text: allLabel, selected: current === 'all' }),
    ...items.map((item) => el('option', {
      value: item,
      text: catLabel(item),
      selected: current === item,
    })),
  ];
  return el('div', { class: 'controls' }, [
    field('Search', el('input', {
      id: 'q',
      type: 'search',
      value: state.q,
      placeholder: 'Name, slug, or chain',
      'aria-label': 'Search protocols',
      oninput: (event) => {
        state.q = event.target.value;
        state.keepSearch = true;
        save();
        render();
      },
    })),
    field('Category', el('select', {
      'aria-label': 'Category',
      onchange: (event) => { state.cat = event.target.value; save(); render(); },
    }, options(categories(), state.cat, 'All categories'))),
    field('Chain', el('select', {
      'aria-label': 'Chain',
      onchange: (event) => { state.chain = event.target.value; save(); render(); },
    }, options(chains(), state.chain, 'All chains'))),
    field('Set', el('select', {
      'aria-label': 'Watchlist or early',
      onchange: (event) => { state.seg = event.target.value; save(); render(); },
    }, [
      el('option', { value: 'all', text: 'All rows', selected: state.seg === 'all' }),
      el('option', { value: 'watch', text: 'Watchlist', selected: state.seg === 'watch' }),
      el('option', { value: 'early', text: 'Early, below the floor', selected: state.seg === 'early' }),
    ])),
    el('p', { class: 'count', text: `${shown} of ${total} ${noun}` }),
  ]);
}

function sortBtn(key, label, numeric) {
  const on = state.sort === key;
  const mark = on ? (state.dir < 0 ? '↓' : '↑') : '';
  return el('th', { class: numeric ? 'num' : null, scope: 'col' }, [
    el('button', {
      type: 'button',
      text: `${label} ${mark}`.trim(),
      onclick: () => {
        if (state.sort === key) state.dir = -state.dir;
        else {
          state.sort = key;
          state.dir = key === 'name' || key === 'rank' ? 1 : -1;
        }
        save();
        render();
      },
    }),
  ]);
}

function boardTable(rows) {
  const max = rows.reduce((m, row) => Math.max(m, row.implied_value_usd), 1);
  const body = rows.map((row) => {
    const parts = explain(row, DATA.fit);
    const facts = planFacts(row, DATA.fit.as_of);
    const changeClass = row.change_7d == null ? '' : row.change_7d >= 0 ? 'up' : 'down';
    return el('tr', null, [
      el('td', { class: 'num', text: String(row.rank) }),
      el('td', null, [
        el('button', {
          class: 'name-btn',
          type: 'button',
          onclick: () => go('detail', row.slug),
        }, [
          el('strong', null, [
            row.name,
            el('span', { class: 'pill', text: row.on_watchlist ? 'list' : 'early' }),
          ]),
          el('span', { class: 'sub', text: `${parts.family} · ${facts.chain} · records no token` }),
        ]),
      ]),
      el('td', { class: 'num', text: money(row.tvl_usd) }),
      el('td', { class: `num ${changeClass}`, text: pct(row.change_7d) }),
      el('td', { class: 'num', text: ageLabel(parts.age_days) }),
      el('td', { class: 'num implied' }, [
        el('span', { class: 'bar', 'aria-hidden': 'true' }, [
          el('i', { style: `width:${Math.max(4, (row.implied_value_usd / max) * 100).toFixed(1)}%` }),
        ]),
        money(row.implied_value_usd),
      ]),
      el('td', { class: 'farm-cell', text: `${money(facts.capital)} · ${facts.hold}d · ${facts.chain}` }),
    ]);
  });
  return el('div', { class: 'sheet' }, [
    el('table', null, [
      el('thead', null, [
        el('tr', null, [
          sortBtn('rank', 'Rank', true),
          sortBtn('name', 'Protocol', false),
          sortBtn('tvl', 'TVL', true),
          sortBtn('change', '7-day', true),
          sortBtn('age', 'Listed', true),
          sortBtn('implied', 'Implied', true),
          el('th', { text: 'To farm' }),
        ]),
      ]),
      el('tbody', null, body.length ? body : [el('tr', null, [el('td', { class: 'empty', colspan: '7', text: 'No protocol matches these filters.' })])]),
    ]),
  ]);
}

function liveTable() {
  const rows = DATA.live.filter((row) => {
    if (state.cat !== 'all' && (row.category || '__none') !== state.cat) return false;
    if (state.chain !== 'all' && !row.chains.includes(state.chain)) return false;
    if (!state.q) return true;
    const hay = `${row.name} ${row.slug} ${row.category || ''}`.toLowerCase();
    return hay.includes(state.q.trim().toLowerCase());
  });
  const body = rows.map((row) => {
    const model = explain(row, DATA.fit).implied;
    const error = (model - row.mcap_usd) / row.mcap_usd;
    return el('tr', null, [
      el('td', null, [
        el('strong', { text: row.name }),
        el('div', { class: 'sub', text: `${row.category || 'Uncategorized'} · token already trades` }),
      ]),
      el('td', { class: 'num', text: money(row.tvl_usd) }),
      el('td', { class: 'num', text: money(row.mcap_usd) }),
      el('td', { class: 'num', text: money(model) }),
      el('td', { class: `num ${error >= 0 ? 'up' : 'down'}`, text: pct(error * 100) }),
    ]);
  });
  return el('div', null, [
    el('p', { class: 'note', text: 'These protocols record a token and a positive market cap, and they are not a CEX. The market cap is the market’s own figure. The model column is the same formula as the board, shown so the fit can be checked against prices that already exist. They are not ranked on the pre-token board.' }),
    controls(rows.length, DATA.live.length, 'live peers'),
    el('div', { class: 'sheet' }, [
      el('table', null, [
        el('thead', null, [el('tr', null, [
          el('th', { text: 'Protocol' }),
          el('th', { class: 'num', text: 'TVL' }),
          el('th', { class: 'num', text: 'Market cap' }),
          el('th', { class: 'num', text: 'Model' }),
          el('th', { class: 'num', text: 'Model vs market' }),
        ])]),
        el('tbody', null, body),
      ]),
    ]),
  ]);
}

function factorRow(label, value) {
  return el('div', { class: 'factor' }, [el('span', { text: label }), el('b', { text: value })]);
}

function detail(slug) {
  const row = DATA.rows.find((item) => item.slug === slug);
  if (!row) {
    return el('div', { class: 'sheet empty' }, [
      el('button', { class: 'back', type: 'button', text: '← Back to the board', onclick: () => go('board') }),
      el('p', { text: 'That slug is not on this board.' }),
    ]);
  }
  const parts = explain(row, DATA.fit);
  const facts = planFacts(row, DATA.fit.as_of);
  const steps = farmSteps(row, DATA.fit.as_of);
  const agree = parts.implied === row.implied_value_usd;
  return el('div', { class: 'sheet detail' }, [
    el('div', null, [
      el('button', { class: 'back', type: 'button', text: '← Back to the board', onclick: () => go('board') }),
      el('h2', { text: row.name }),
      el('p', { class: 'meta', text: `${row.category || 'Uncategorized'} · ${parts.family} family · ${row.chains.join(', ') || 'chain not recorded'} · ${row.on_watchlist ? 'on the watchlist' : 'below the floor, off the watchlist'}` }),
      el('div', { class: 'statgrid' }, [
        el('div', { class: 'stat' }, [el('b', { class: 'implied', text: money(row.implied_value_usd) }), el('span', { text: `Implied value · rank ${row.rank}` })]),
        el('div', { class: 'stat' }, [el('b', { text: money(row.tvl_usd) }), el('span', { text: 'TVL' })]),
        el('div', { class: 'stat' }, [el('b', { class: row.change_7d == null ? '' : row.change_7d >= 0 ? 'up' : 'down', text: pct(row.change_7d) }), el('span', { text: 'TVL, 7 days' })]),
        el('div', { class: 'stat' }, [el('b', { text: ageLabel(parts.age_days) }), el('span', { text: parts.age_days == null ? 'Listing date missing' : 'Days listed, no token recorded' })]),
      ]),
      el('p', { class: 'panel-title', text: 'Value breakdown' }),
      el('div', { class: 'factors' }, [
        factorRow('Power-law base, exp(α + β ln TVL)', money(parts.base)),
        factorRow(`${parts.family} peers ×`, `${parts.family_multiple.toFixed(2)}`),
        factorRow(`Listing age × (${parts.age_used}d vs ${DATA.fit.age_impute_days}d)`, parts.age_factor.toFixed(2)),
        factorRow(parts.growth > 0 ? `Growth premium × (g+ ${(parts.growth * 100).toFixed(1)}%)` : 'Growth premium × (7-day change is not up)', parts.growth_factor.toFixed(2)),
        factorRow(agree ? 'Rounded implied, matches the board' : 'Rounded implied', money(parts.implied)),
      ]),
      el('p', { class: 'note', text: `${row.name} records no token: market cap, CoinGecko id and symbol are all null. The figure is what a token would be worth if this protocol priced like the fitted peers, not a promise that one is issued.` }),
    ]),
    el('div', null, [
      el('p', { class: 'panel-title', text: `Farm on ${facts.chain} · ${money(facts.capital)} capital · ${facts.hold} days · gas about ${money(facts.gas)}` }),
      el('ol', { class: 'steps' }, steps.map((step, i) => el('li', null, [
        el('em', { text: String(i + 1) }),
        el('span', { text: step }),
      ]))),
    ]),
  ]);
}

function fitView() {
  const fit = DATA.fit;
  const families = [...fit.families].sort((a, b) => b.multiple - a.multiple || a.family.localeCompare(b.family));
  const paras = [
    `α and β are a Huber fit of ln(market cap) on ln(TVL). The peers are the ${fit.peer_count} protocols that record a token and a positive market cap and are not a CEX. Huber down-weights a multiple that sits far from the line. β is ${fit.beta_tvl.toFixed(3)}, near one half, so implied value grows about with the square root of TVL.`,
    `Held out twice. Five folds by a FNV-1a hash of the slug: pooled R² ${fit.r2_oof.toFixed(3)}, median absolute percentage error ${(fit.mdape_oof * 100).toFixed(0)}%. A second split, odd and even hashes: R² ${fit.r2_half.toFixed(3)}. TVL alone, same five folds, scores ${fit.r2_tvl_only_oof.toFixed(3)}. A single mcap/TVL ratio scores ${fit.r2_flat_oof.toFixed(3)}. The error is wide because live multiples span orders of magnitude; the rank is a peer-relative estimate.`,
    `κ is the family’s median residual after the TVL line, shrunk by n/(n+${fit.shrink}). A family with fewer than two peers stays at 1.00×. The same κ is applied to a pre-token protocol in that family.`,
    `A free slope on 7-day change was slightly negative and lowered the held-out R², on a week when most peers’ TVL fell. g+ keeps only the positive part, capped at ${fit.growth_cap_pct}%, weight ${fit.growth_weight}. A rising protocol gets a premium. A falling one is not punished.`,
    `The free age slope was also negative, and a large slope failed the holdout, so the power stays at ${fit.age_power}. Age is days listed, floored at ${fit.age_floor_days}, measured against the peer median of ${fit.age_impute_days} days. A long listing with no token recorded is a small discount. A missing date uses the median, so it adds nothing. Chain count did not help the holdout, so the chain prices the farm — where you transact, what gas costs — and not the multiple.`,
    `Every watchlist slug is on the board. Protocols at or above the $${(DATA.floor_usd / 1e6).toFixed(0)}M floor that the watchlist leaves out stay off it: that list already dropped wrapped, staked, bridged and parented products, and the snapshot does not carry parentProtocol. Below the floor, those same category and name rules are applied here. That is the early set.`,
  ];
  return el('div', { class: 'sheet fit' }, [
    el('h2', { text: 'How the implied value is fitted' }),
    ...paras.map((text) => el('p', { text })),
    el('div', { class: 'fit-grid' }, [
      el('div', null, [
        el('p', { class: 'panel-title', text: 'Family multiple' }),
        el('table', { class: 'mini' }, [
          el('thead', null, [el('tr', null, [
            el('th', { text: 'Family' }),
            el('th', { class: 'num', text: 'Peers' }),
            el('th', { class: 'num', text: 'Multiple' }),
          ])]),
          el('tbody', null, families.map((fam) => el('tr', null, [
            el('td', { text: fam.family }),
            el('td', { class: 'num', text: String(fam.n) }),
            el('td', { class: 'num', text: `${fam.multiple.toFixed(2)}×` }),
          ]))),
        ]),
      ]),
      el('div', null, [
        el('p', { class: 'panel-title', text: 'Five folds, R² on ln market cap' }),
        el('table', { class: 'mini' }, [
          el('tbody', null, fit.fold_r2.map((value, i) => el('tr', null, [
            el('td', { text: `Fold ${i + 1}` }),
            el('td', { class: value < 0 ? 'num warn' : 'num', text: value.toFixed(3) }),
          ]))),
        ]),
        el('p', { class: 'note', text: `In-sample R² is ${fit.r2_in.toFixed(3)}. Per-fold scores move because a few peers have extreme multiples. Read the pooled figure.` }),
      ]),
    ]),
  ]);
}

function driftCount() {
  let n = 0;
  for (const row of DATA.rows) if (explain(row, DATA.fit).implied !== row.implied_value_usd) n += 1;
  return n;
}

function render() {
  if (!DATA) {
    root.replaceChildren(el('p', { class: 'empty', text: 'data.js is missing. Run main.ts so it is written beside this folder.' }));
    return;
  }
  const drift = driftCount();
  const filtered = sorted(DATA.rows.filter(matches));
  const parts = [
    header(),
    el('section', { class: 'formula' }, [
      el('code', { text: formulaLine() }),
      chips(),
    ]),
  ];
  if (drift > 0) {
    parts.push(el('p', { class: 'note warn', text: `${drift} rows do not recompute to the board value.` }));
  }
  if (state.view === 'fit') parts.push(fitView());
  else if (state.view === 'live') parts.push(liveTable());
  else if (state.view === 'detail') parts.push(detail(state.slug));
  else {
    parts.push(controls(filtered.length, DATA.rows.length, 'protocols'));
    parts.push(boardTable(filtered));
  }
  root.replaceChildren(el('div', { class: 'wrap' }, parts));
  if (state.keepSearch) {
    const box = document.getElementById('q');
    if (box) {
      box.focus();
      const end = box.value.length;
      box.setSelectionRange(end, end);
    }
    state.keepSearch = false;
  }
}

document.addEventListener('keydown', (event) => {
  const typing = event.target && (event.target.tagName === 'INPUT' || event.target.tagName === 'SELECT');
  if (event.key === '/' && !typing) {
    event.preventDefault();
    if (state.view !== 'board' && state.view !== 'live') go('board');
    const box = document.getElementById('q');
    if (box) box.focus();
  }
  if (event.key === 'Escape' && state.view === 'detail') go('board');
});

window.addEventListener('hashchange', () => {
  const next = load();
  Object.assign(state, next);
  render();
});

render();
