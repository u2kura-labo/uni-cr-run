import { parseJsonl, normalizeMatch, TEAMS } from './schema.js';
import { loadAll, addRecords, clearAll, setEdits } from './store.js';
import { applyEdits, hasEdits, EDIT_KINDS } from './edits.js';
import { MatchIndex } from './dedupe.js';
import {
  applyFilter, summary, groupBy, peerComparison, chanceRange,
  buildPlayerHistory, buildDistribution, scoreMatch, selfScore, playerKey, selfKey, byTier,
  expectedWinRate, luckOf, luckBalance,
  PERF_WEIGHTS, SCORE_PRIOR, ROLE_LABELS, WINRATE_PRIOR, MIN_JOB_ROWS,
} from './stats.js';
import { lineChart, barChart, columnChart, divergingChart, showTooltip, hideTooltip } from './charts.js';
import { jobName, roleGroup } from './jobs.js';
import { h, fill } from './dom.js';
import * as f from './format.js';

const PAGE_SIZE = 30;
const TEAM_NAMES = { astra: 'アストラ', umbra: 'アンブラ' };
const RESULT_NAMES = { win: '勝ち', lose: '負け' };

const state = {
  matches: [],
  broken: 0,
  filter: { days: 0, job: '', char: '' },
  listLimit: PAGE_SIZE,
  openMatch: null,
  history: new Map(),
  playerQuery: '',
  playerSort: 'n',
  tab: 'overview',
};

const TABS = ['overview', 'analysis', 'matches', 'players'];

const $ = (sel) => document.querySelector(sel);

// ---------- 読み込み ----------

async function reload() {
  const stored = await loadAll();
  // 先に取り込んだものを残す（以前の版で二重に入ったものがあっても、表示は1つにする）
  stored.sort((a, b) => (a.importedAt ?? 0) - (b.importedAt ?? 0));
  const matches = [];
  const index = new MatchIndex();
  let broken = 0;
  for (const rec of stored) {
    let m;
    try {
      m = normalizeMatch(applyEdits(rec.raw, rec.edits));
    } catch {
      broken++;
      continue;
    }
    m.edits = rec.edits ?? null;
    if (index.find(m)) continue;
    index.add(m);
    matches.push(m);
  }
  matches.sort((a, b) => b.time - a.time);
  state.matches = matches;
  state.broken = broken;
  state.historyCache = new Map();
  // 成績の位置は、読み込んだ全データの全プレイヤーの中で出す
  state.dist = buildDistribution(matches);
  pickDefaultChar();
  render();
}

async function importText(text, sourceName) {
  const { records, errors, duplicatesInFile } = parseJsonl(text);
  // 取り込み済みの試合、同じファイル内の重複を、id と中身の両方で飛ばす
  const index = new MatchIndex(state.matches);
  const fresh = [];
  const skipped = { id: duplicatesInFile, content: 0, near: 0 };
  for (const rec of records) {
    const m = normalizeMatch(rec.raw);
    const reason = index.find(m);
    // 同じ id の試合は、中身が変わっていれば新しい中身にする（ジョブを書き足したファイルを読み込み直したとき）
    if (reason === 'id') {
      fresh.push(rec);
      continue;
    }
    if (reason) {
      skipped[reason]++;
      continue;
    }
    index.add(m);
    fresh.push(rec);
  }
  const { added, updated, duplicates } = await addRecords(fresh);
  skipped.id += duplicates;

  const parts = [`${sourceName}：${added} 試合を追加しました`];
  if (updated) parts.push(`${updated} 試合は取り込み済みの記録を新しい中身にしました（画面から直した勝ち負けはそのままです）`);
  if (skipped.id) parts.push(`${skipped.id} 試合は取り込み済みでした`);
  if (skipped.content) parts.push(`${skipped.content} 試合は中身が同じ試合がすでにあったので飛ばしました`);
  if (skipped.near) parts.push(`${skipped.near} 試合はほぼ同じ試合（同じ顔ぶれ・近い時刻・数字の 9 割以上が一致）がすでにあったので飛ばしました`);
  if (errors.length) parts.push(`${errors.length} 行は読めませんでした`);
  showNotice(parts.join('。') + '。', errors);
  await reload();
}

async function importFiles(files) {
  for (const file of files) {
    try {
      await importText(await file.text(), file.name);
    } catch (err) {
      showNotice(`${file.name} を読み込めませんでした：${err.message}`);
    }
  }
}

// このブラウザの全試合を 1 つの JSONL にして保存する（古い順）。別の PC・ブラウザでそのまま読み込める
async function exportAll() {
  const stored = await loadAll();
  const lines = stored
    .map((rec) => applyEdits(rec.raw, rec.edits)) // 画面から直した内容は、直したあとの形で書き出す
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
    .map((raw) => JSON.stringify(raw));
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const a = h('a', { href: url, download: `conflict-record-${stamp}.jsonl` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showNotice(`${lines.length} 試合をエクスポートしました。別の PC・ブラウザでは「JSONL を読み込む」でこのファイルを読み込んでください。`);
}

async function importSample() {
  const res = await fetch('sample/matches.sample.jsonl');
  if (!res.ok) {
    showNotice('サンプルデータを読み込めませんでした。');
    return;
  }
  await importText(await res.text(), 'サンプルデータ');
}

function showNotice(message, errors = []) {
  const box = $('#notice');
  const children = [h('p', {}, message)];
  if (errors.length) {
    children.push(h('details', {},
      h('summary', {}, '読めなかった行'),
      h('ul', {}, errors.slice(0, 50).map((e) => h('li', {}, `${e.line} 行目：${e.message}`))),
      errors.length > 50 ? h('p', { class: 'muted' }, `ほか ${errors.length - 50} 行`) : null,
    ));
  }
  children.push(h('button', { class: 'link', type: 'button', onclick: () => { box.hidden = true; } }, '閉じる'));
  fill(box, ...children);
  box.hidden = false;
}

// ---------- 描画 ----------

function render() {
  const hasData = state.matches.length > 0;
  $('#empty').hidden = hasData;
  $('#dashboard').hidden = !hasData;
  $('#clear').disabled = !hasData;
  $('#export').disabled = !hasData;
  $('#count').textContent = hasData ? `保存済み ${state.matches.length} 試合` : '';
  if (!hasData) return;

  renderFilters();
  renderCharHead();
  // 対戦履歴は、期間・ジョブの絞り込みに関係なく、選んでいるキャラの全試合から作る
  state.history = historyFor(state.filter.char);
  const filtered = applyFilter(state.matches, state.filter);
  $('#filtered-empty').hidden = filtered.length > 0;
  $('#filtered').hidden = filtered.length === 0;
  if (!filtered.length) return;

  renderKpis(filtered);
  renderTrend(filtered);
  renderGroups(filtered);
  renderPeers(filtered);
  renderMatchList(filtered);
  renderPlayers();
}

// ---------- 自分のキャラクター ----------

// 記録に出てくる自分のキャラ（名前＋ワールド）。最近遊んだ順
function charList() {
  const chars = new Map();
  for (const m of state.matches) {
    const key = selfKey(m);
    if (!chars.has(key)) chars.set(key, { key, name: m.self.name, world: m.self.world, n: 0, last: m });
    chars.get(key).n++;
  }
  return [...chars.values()];
}

// 選んでいたキャラを復元する。なければ一番最近遊んだキャラ
function pickDefaultChar() {
  const chars = charList();
  let saved = null;
  try { saved = localStorage.getItem('char'); } catch { /* 覚えられなくても動く */ }
  if (saved === '' && chars.length > 1) state.filter.char = '';
  else if (saved && chars.some((c) => c.key === saved)) state.filter.char = saved;
  else state.filter.char = chars[0]?.key ?? '';
}

function historyFor(char) {
  const key = char || '*';
  if (!state.historyCache.has(key)) {
    state.historyCache.set(key, buildPlayerHistory(applyFilter(state.matches, { char }), state.dist));
  }
  return state.historyCache.get(key);
}

// タブの上に、選んでいるキャラの名前を出す
function renderCharHead() {
  const chars = charList();
  const c = chars.find((x) => x.key === state.filter.char);
  const box = $('#char-head');
  if (!c) {
    fill(box, 
      h('div', { class: 'char-name' }, 'すべてのキャラ'),
      h('div', { class: 'char-meta' }, `${chars.length} キャラ・${state.matches.length} 試合`),
    );
    return;
  }
  const rank = c.last.rank?.after;
  fill(box, 
    h('div', { class: 'char-name' }, c.name),
    h('div', { class: 'char-meta' }, [c.world, rank, `${c.n} 試合`, `最終 ${f.dateTime(c.last.time)}`].filter(Boolean).join('・')),
  );
}

function renderFilters() {
  const chars = charList();
  const charSelect = $('#filter-char');
  fill(charSelect, 
    ...(chars.length > 1 ? [h('option', { value: '' }, `すべてのキャラ（${state.matches.length}）`)] : []),
    ...chars.map((c) => h('option', { value: c.key }, `${c.name}（${c.world}・${c.n}）`)),
  );
  charSelect.value = state.filter.char;
  charSelect.disabled = chars.length <= 1;

  const jobs = groupBy(applyFilter(state.matches, { char: state.filter.char }), (m) => m.self.job ?? '');
  const select = $('#filter-job');
  const current = state.filter.job;
  fill(select, 
    h('option', { value: '' }, 'すべてのジョブ'),
    ...jobs.map((g) => h('option', { value: g.key || '-' }, `${jobName(g.key || null)}（${g.n}）`)),
  );
  if (current && !jobs.some((g) => (g.key || '-') === current)) state.filter.job = '';
  select.value = state.filter.job;
  $('#filter-days').value = String(state.filter.days);
}

function kpi(label, value, sub) {
  return stat(label, value, sub);
}

// 大きめの数字 1 つ（ラベル・値・補足）
function stat(label, value, sub, size = '') {
  return h('div', { class: `stat ${size}` },
    h('div', { class: 'stat-label' }, label),
    h('div', { class: 'stat-value' }, value),
    sub ? h('div', { class: 'stat-sub' }, sub) : null,
  );
}

function renderHero(matches) {
  const sum = summary(matches);
  const recent = matches.slice(0, 5);
  let streak = 0;
  for (const m of matches) {
    if (m.result !== matches[0].result) break;
    streak++;
  }
  const recentWins = recent.filter((m) => m.result === 'win').length;
  const rank = matches.find((m) => m.rank?.after)?.rank.after ?? null;
  const firstRank = [...matches].reverse().find((m) => m.rank?.before)?.rank.before ?? null;

  // 勝率の下に、勝ちと負けの割合をゲージで（ゲームの進行度のゲージと同じ見せ方）
  const winStat = stat('勝率', f.pct(sum.winRate, 1), `${sum.wins} 勝 ${sum.n - sum.wins} 敗・${sum.n} 試合`, 'lg');
  winStat.querySelector('.stat-value').after(
    h('div', { class: 'wl-bar', role: 'img', 'aria-label': `勝ち ${sum.wins}・負け ${sum.n - sum.wins}` },
      sum.wins ? h('span', { class: 'w', style: `flex-grow: ${sum.wins}` }) : null,
      sum.n - sum.wins ? h('span', { class: 'l', style: `flex-grow: ${sum.n - sum.wins}` }) : null,
    ),
  );

  fill($('#hero'),
    winStat,
    stat('スコア', f.int(avgScore(matches)), '同じジョブの中の位置（50 = 真ん中）', 'lg key'),
    stat('ランク', rank ?? '–', firstRank && firstRank !== rank ? `期間の最初 ${firstRank}` : '', 'rank'),
    h('div', { class: 'stat' },
      h('div', { class: 'stat-label' }, '直近 5 試合'),
      h('div', { class: 'form-strip', role: 'list', 'aria-label': '直近 5 試合（左が新しい）' },
        recent.map((m) => h('span', {
          class: `form-pip ${m.result}`,
          role: 'listitem',
          title: `${f.dateTime(m.time)}・${RESULT_NAMES[m.result]}・${jobName(m.self.job)}`,
        }, m.result === 'win' ? '勝' : '負')),
      ),
      h('div', { class: 'stat-sub' }, `${recentWins} 勝・${streak} ${matches[0].result === 'win' ? '連勝中' : '連敗中'}`),
    ),
  );
}

function renderKpis(matches) {
  renderHero(matches);
  const sum = summary(matches);
  const luck = luckBalance(matches, state.history);
  fill($('#kpis'), 
    stat('平均 K / D / A', `${f.dec(sum.avg.k)} / ${f.dec(sum.avg.d)} / ${f.dec(sum.avg.a)}`),
    stat('平均 与ダメージ', f.big(sum.avg.dmg)),
    stat('平均 与ヒール', f.big(sum.avg.heal)),
    stat('平均 移送時間', f.clock(sum.avg.crystal)),
    // PT運：味方と敵のメンバーから予想した勝率より、実際にどれだけ多く（少なく）勝てたか
    luck ? stat('PT運',
      `${luck.diff >= 0 ? '+' : ''}${Math.round(luck.diff * 100)}%`,
      `勝率予想 ${f.pct(luck.predicted)} → 実際の勝率 ${f.pct(luck.actual)}（${luck.n} 試合）`) : null,
  );
}

// ジョブ名に役割の色の印を付ける
function jobChip(code, recorded = null) {
  const role = roleGroup(code, recorded);
  return h('span', { class: role ? `job ${role}` : 'job' }, jobName(code, recorded));
}

function avgScore(matches) {
  const scores = matches.map((m) => selfScore(m, state.dist)).filter((x) => x?.score != null);
  const fair = scores.filter((x) => x.reliable);
  const xs = (fair.length ? fair : scores).map((x) => x.score);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

// 勝率の推移：期間内の全試合について、その試合までの「直近 10 試合の勝率」（移動勝率）を打つ。
// 直近 10 試合だけを 1 試合目からの累積で描いていたときは、最初の 1〜2 試合で 100% や 0% に振れて
// あとは平らになるだけで、調子の波が見えなかった。
const TREND_WINDOW = 10;

function renderTrend(matches) {
  const sorted = [...matches].filter((m) => m.result === 'win' || m.result === 'lose').sort((a, b) => a.time - b.time);
  const points = sorted.map((m, i) => {
    const window = sorted.slice(Math.max(0, i - TREND_WINDOW + 1), i + 1);
    const wins = window.filter((w) => w.result === 'win').length;
    const n = window.length;
    // 10 試合たまるまでは線を引かない（1〜2 試合で 100% や 0% に振れて目立つだけなので）。全体が 10 試合に満たないときは、そこまでの勝率で引く
    const enough = n === TREND_WINDOW || sorted.length < TREND_WINDOW;
    return {
      x: i + 1,
      y: enough ? wins / n : null,
      cls: m.result,
      tip: [
        enough
          ? { value: f.pct(wins / n), label: `直近 ${n} 試合の勝率（${wins} 勝 ${n - wins} 敗）`, key: 'line-key' }
          : { value: '—', label: `${i + 1} 試合目（${TREND_WINDOW} 試合たまってから線を引きます）` },
        { value: RESULT_NAMES[m.result], label: `${f.dateTime(m.time)}・${jobName(m.self.job)}${m.map ? `・${m.map}` : ''}` },
      ],
    };
  });
  const wins = sorted.filter((m) => m.result === 'win').length;
  const overall = sorted.length ? wins / sorted.length : null;
  lineChart($('#trend-chart'), points, {
    ref: overall,
    refLabel: overall == null ? '' : `期間の勝率 ${f.pct(overall)}`,
    strip: true,
    endLabel: f.pct(points.at(-1)?.y),
    xTicks: dayTicks(sorted),
    ariaLabel: `${sorted.length} 試合の、直近 ${TREND_WINDOW} 試合の勝率の推移`,
  });
}

// 横軸の目盛り：日付が変わった最初の試合に、その日付を出す（多すぎるときは間引く）
function dayTicks(sorted) {
  const ticks = [];
  let last = '';
  sorted.forEach((m, i) => {
    const day = f.day(m.time);
    if (day !== last) ticks.push({ x: i + 1, label: day });
    last = day;
  });
  const every = Math.ceil(ticks.length / 6);
  return ticks.filter((_, i) => i % every === 0);
}

function groupTable(groups, keyHeader, keyLabel) {
  return h('table', { class: 'data' },
    h('thead', {}, h('tr', {},
      h('th', {}, keyHeader),
      ...['試合', '勝率', 'K', 'D', 'A', '与ダメ', '与ヒール'].map((t) => h('th', { class: 'num' }, t)),
    )),
    h('tbody', {}, groups.map((g) => h('tr', {},
      h('td', {}, keyLabel(g.key)),
      h('td', { class: 'num' }, f.int(g.n)),
      h('td', { class: 'num' }, f.pct(g.winRate)),
      h('td', { class: 'num' }, f.dec(g.avg.k)),
      h('td', { class: 'num' }, f.dec(g.avg.d)),
      h('td', { class: 'num' }, f.dec(g.avg.a)),
      h('td', { class: 'num' }, f.big(g.avg.dmg)),
      h('td', { class: 'num' }, f.big(g.avg.heal)),
    ))),
  );
}

function winRateBars(container, groups, keyLabel, what) {
  barChart(container, groups.map((g) => ({
    label: keyLabel(g.key),
    value: g.winRate,
    valueLabel: `${f.pct(g.winRate)}・${g.n}試合`,
    tip: [
      { value: f.pct(g.winRate), label: '勝率' },
      { value: `${g.wins} 勝 ${g.n - g.wins} 敗`, label: keyLabel(g.key) },
    ],
  })), {
    max: 1,
    ref: 0.5,
    ticks: [0, 0.5, 1].map((v) => ({ value: v, label: `${v * 100}%` })),
    ariaLabel: `${what}の勝率`,
  });
}

function renderGroups(matches) {
  const jobLabel = (k) => jobName(k || null);
  const mapLabel = (k) => k || '不明';
  const jobs = groupBy(matches, (m) => m.self.job ?? '');
  const maps = groupBy(matches, (m) => m.map ?? '');
  winRateBars($('#job-chart'), jobs, jobLabel, 'ジョブ別');
  fill($('#job-table'), groupTable(jobs, 'ジョブ', jobLabel));
  winRateBars($('#map-chart'), maps, mapLabel, 'マップ別');
  fill($('#map-table'), groupTable(maps, 'マップ', mapLabel));
  const tierLabel = (k) => k || '不明';
  const tiers = byTier(matches);
  winRateBars($('#tier-chart'), tiers, tierLabel, 'ランク別');
  fill($('#tier-table'), groupTable(tiers, 'ランク', tierLabel));
  // 時間帯：朝 5 時を 1 日の始まりにして 3 時間ずつ（深夜 2〜5 時が一番あと）。時刻の順に並べる
  const hours = groupBy(matches, (m) => Math.floor(((new Date(m.time).getHours() - DAY_CUTOFF_HOURS + 24) % 24) / HOUR_SPAN))
    .sort((a, b) => a.key - b.key);
  winRateBars($('#hour-chart'), hours, hourLabel, '時間帯別');
  fill($('#hour-table'), groupTable(hours, '時間帯', hourLabel));
  // 曜日：月曜から並べる
  const weekdayLabel = (k) => `${WEEKDAYS[(k + 1) % 7]}曜`;
  const weekdays = groupBy(matches, (m) => (new Date(m.time - DAY_CUTOFF_HOURS * 3600 * 1000).getDay() + 6) % 7)
    .sort((a, b) => a.key - b.key);
  winRateBars($('#weekday-chart'), weekdays, weekdayLabel, '曜日別');
  fill($('#weekday-table'), groupTable(weekdays, '曜日', weekdayLabel));
  renderStreaks(matches);
}

// 直前の流れ：その試合の直前に何連勝・何連敗していたか。
// 連戦（前の試合から 30 分以内）の中だけで数え、間が空いたら「初戦」から数え直す。
// 左から右へ「連敗 → 初戦 → 連勝」と並べて、勝ちが続くほど勝率が下がるか（上がるか）を傾きで見せる。
const STREAK_GAP_MIN = 30;
const STREAK_CAP = 3;
const STREAK_FEW = 5;
function streakLabel(k) {
  if (k === 0) return '初戦';
  const n = Math.abs(k);
  const word = k > 0 ? (n === 1 ? '勝' : '連勝') : (n === 1 ? '敗' : '連敗');
  return `${n}${word}${n === STREAK_CAP ? '〜' : ''}`;
}

function renderStreaks(matches) {
  const streakOf = new Map();
  let prev = null;
  let streak = 0; // +n = n 連勝中、-n = n 連敗中
  for (const m of [...matches].sort((a, b) => a.time - b.time)) {
    if (!prev || m.time - prev.time > STREAK_GAP_MIN * 60e3) streak = 0;
    streakOf.set(m, Math.max(-STREAK_CAP, Math.min(STREAK_CAP, streak)));
    streak = m.result === 'win' ? Math.max(streak, 0) + 1 : Math.min(streak, 0) - 1;
    prev = m;
  }
  const groups = groupBy(matches, (m) => streakOf.get(m));
  const all = summary(matches);
  const byKey = new Map(groups.map((g) => [g.key, g]));
  const rows = [];
  for (let k = -STREAK_CAP; k <= STREAK_CAP; k++) {
    const g = byKey.get(k);
    const label = streakLabel(k);
    const short = k === 0 ? '初戦' : `${Math.abs(k)}${k > 0 ? '勝' : '敗'}${Math.abs(k) === STREAK_CAP ? '〜' : ''}`;
    const range = g ? chanceRange(g.n, all.winRate) : null;
    const out = range != null && (g.winRate < range[0] || g.winRate > range[1]);
    rows.push(g
      ? {
        range,
        out,
        label,
        short,
        sub: `${g.n}試合`,
        shortSub: String(g.n),
        value: g.winRate,
        valueLabel: f.pct(g.winRate),
        few: g.n < STREAK_FEW,
        tip: [
          { value: f.pct(g.winRate), label: k === 0 ? '初戦の勝率' : `直前 ${label}のときの勝率` },
          { value: `${g.wins} 勝 ${g.n - g.wins} 敗`, label: g.n < STREAK_FEW ? '試合が少ないので参考程度' : '' },
          { value: `${f.pct(range[0])}〜${f.pct(range[1])}`, label: out ? '偶然の範囲の外（偶然では出にくい差）' : '偶然の範囲（このくらいはぶれる）' },
        ],
      }
      : { label, short, sub: '0試合', shortSub: '0', value: 0, valueLabel: '', tip: [{ value: '—', label: 'まだ試合がありません' }] });
  }
  columnChart($('#streak-chart'), rows, {
    ref: matches.length ? all.winRate : null,
    refLabel: matches.length ? f.pct(all.winRate) : '',
    refName: '全体',
    leftNote: '← 負けが続いている',
    rightNote: '勝ちが続いている →',
    ariaLabel: '直前の連勝・連敗ごとの勝率',
  });
  const ordered = [...groups].sort((a, b) => a.key - b.key);
  fill($('#streak-table'), groupTable(ordered, '直前', streakLabel));
}

const HOUR_SPAN = 3;
function hourLabel(band) {
  const from = (DAY_CUTOFF_HOURS + band * HOUR_SPAN) % 24;
  return `${from}〜${(from + HOUR_SPAN) % 24 || 24} 時`;
}

function renderPeers(matches) {
  const { rows, usedMatches, peerSamples } = peerComparison(matches);
  $('#peer-note').textContent = usedMatches
    ? `自分の ${usedMatches} 試合を、同じジョブの他のプレイヤー（のべ ${peerSamples} 人）の平均と比べています。`
    : '同じジョブの他のプレイヤーのデータがまだありません（ジョブが記録された試合が必要です）。';
  const usable = usedMatches > 0;
  $('#peer-chart').hidden = !usable;
  $('#peer-table').hidden = !usable;
  if (!usable) return;

  divergingChart($('#peer-chart'), rows.map((r) => ({
    label: r.label,
    value: r.diff,
    valueLabel: f.signedPct(r.diff),
    tip: [
      { value: f.metric(r.selfAvg, r.format), label: '自分の平均' },
      { value: f.metric(r.peerAvg, r.format), label: '同ジョブ平均' },
    ],
  })), { ariaLabel: '同じジョブの平均との差' });

  fill($('#peer-table'), h('table', { class: 'data' },
    h('thead', {}, h('tr', {},
      h('th', {}, '項目'),
      h('th', { class: 'num' }, '自分の平均'),
      h('th', { class: 'num' }, '同ジョブ平均'),
      h('th', { class: 'num' }, '差'),
    )),
    h('tbody', {}, rows.map((r) => h('tr', {},
      h('td', {}, r.label),
      h('td', { class: 'num' }, f.metric(r.selfAvg, r.format)),
      h('td', { class: 'num' }, f.metric(r.peerAvg, r.format)),
      h('td', { class: 'num' }, f.signedPct(r.diff)),
    ))),
  ));
}

// 勝ち・負けは、直近 5 試合と同じ色つきのチップで
function resultBadge(result) {
  return h('span', { class: `result-chip ${result}` }, RESULT_NAMES[result] ?? '–');
}

// 試合一覧を日ごとに区切る。夜更かしの試合（0 時〜5 時）は前の日に入れる（1 回の遊びが 2 日に割れないように）
const DAY_CUTOFF_HOURS = 5;
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
function playDay(ms) {
  const d = new Date(ms - DAY_CUTOFF_HOURS * 3600 * 1000);
  return {
    key: `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`,
    label: `${d.getMonth() + 1}/${d.getDate()}（${WEEKDAYS[d.getDay()]}）`,
  };
}

function renderMatchList(matches) {
  const shown = matches.slice(0, state.listLimit);
  // その日の試合数と勝敗は、「もっと見る」で隠れている分も含めて数える
  const days = new Map();
  for (const m of matches) {
    const { key } = playDay(m.time);
    const d = days.get(key) ?? { n: 0, wins: 0 };
    d.n++;
    if (m.result === 'win') d.wins++;
    days.set(key, d);
  }
  const body = h('tbody');
  let lastDay = null;
  for (const m of shown) {
    const day = playDay(m.time);
    if (day.key !== lastDay) {
      lastDay = day.key;
      const d = days.get(day.key);
      body.append(h('tr', { class: 'day-row' },
        h('td', { colspan: 9 },
          h('strong', {}, day.label),
          h('span', { class: 'day-sum' }, `${d.n} 試合・${d.wins} 勝 ${d.n - d.wins} 敗・勝率 ${f.pct(d.wins / d.n)}`),
        ),
      ));
    }
    // 行を押したら、いまの画面の上にポップアップで出す（表の中で開くと、位置が動いて見失う）
    const marked = state.openMatch === m.id;
    const open = () => showMatch(m.id);
    body.append(h('tr', {
      class: `match-row ${m.result}${marked ? ' open' : ''}`,
      tabindex: 0,
      role: 'button',
      onclick: open,
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } },
    },
      h('td', { title: f.dateTime(m.time) }, f.time(m.time)),
      h('td', {}, resultBadge(m.result)),
      h('td', {}, jobChip(m.self.job)),
      h('td', {}, m.map ?? '不明'),
      h('td', { class: 'num' }, `${m.self.k} / ${m.self.d} / ${m.self.a}`),
      h('td', { class: 'num' }, f.big(m.self.dmg)),
      h('td', { class: 'num' }, f.big(m.self.heal)),
      h('td', { class: 'num' }, f.clock(m.self.crystal)),
      h('td', {}, m.warnings.length ? h('span', { class: 'warn', title: m.warnings.join('\n') }, '要確認') : ''),
    ));
  }

  const table = h('table', { class: 'data matches' },
    h('thead', {}, h('tr', {},
      h('th', {}, '時刻'), h('th', {}, '結果'), h('th', {}, 'ジョブ'), h('th', {}, 'マップ'),
      h('th', { class: 'num' }, 'K / D / A'), h('th', { class: 'num' }, '与ダメ'),
      h('th', { class: 'num' }, '与ヒール'), h('th', { class: 'num' }, '移送'), h('th', {}, ''),
    )),
    body,
  );
  const more = matches.length > shown.length
    ? h('button', { type: 'button', class: 'secondary', onclick: () => { state.listLimit += PAGE_SIZE; renderMatchList(matches); } },
        `もっと見る（残り ${matches.length - shown.length} 試合）`)
    : null;
  fill($('#match-list'), h('div', { class: 'table-scroll' }, table), more);
}

// スコアのマス。detail（その試合の内訳）があれば、クリック・カーソルで内訳を出す
function scoreCell(score, reliable = true, detail = null) {
  if (score == null) return '–';
  // 50 を中心に 5 段階で色を付ける（高いほど青緑、低いほど朱）
  const band = score >= 75 ? 'hi2' : score >= 60 ? 'hi1' : score > 40 ? 'mid' : score > 25 ? 'lo1' : 'lo2';
  const cls = `score ${band}${reliable ? '' : ' ref'}`;
  const text = `${f.int(score)}${reliable ? '' : '*'}`;
  if (!detail) {
    return h('span', { class: cls, title: reliable ? '' : 'ジョブが分からないため、10 人全員と比べた参考値' }, text);
  }
  const show = (e) => {
    e?.stopPropagation();
    const rect = e?.currentTarget?.getBoundingClientRect?.();
    if (rect) showTooltip(rect.left, rect.bottom, scoreReasonRows(detail));
  };
  return h('span', {
    class: `${cls} clickable-score`, tabindex: 0, role: 'button', 'aria-label': `スコア ${text} の内訳`,
    onclick: show, onmouseenter: show, onfocus: show, onmouseleave: hideTooltip, onblur: hideTooltip,
  }, text);
}

function playerButton(p) {
  if (p.self || !p.name) return p.name;
  return h('button', { type: 'button', class: 'player-link', onclick: (e) => { e.stopPropagation(); openPlayer(playerKey(p)); } }, p.name);
}

// 過去の対戦：この試合も含めた、会った回数とスコア（平均）
function pastCell(p) {
  if (p.self) return '';
  const hist = state.history.get(playerKey(p));
  if (!hist || hist.n <= 1) return h('span', { class: 'muted' }, '初');
  return h('span', { title: `${hist.confidence.label}・スコア（試合のスコアの平均。回数が少ないうちは 50 に寄せる）` }, `${hist.n} 戦・${f.int(hist.score)}`);
}

// ---------- スコアの内訳 ----------

const PART_LABELS = { k: 'K', d: 'D', a: 'A', dmg: '与ダメ', taken: '被ダメ', heal: '与ヒール', crystal: '移送' };

function weightText(weights, labels) {
  return Object.entries(weights).map(([k, w]) => `${labels[k]} ${Math.round(w * 100)}%`).join('・');
}

const PERF_LABELS = { dmg: '与ダメ', d: 'デス（少ないほど良い）', k: 'キル' };
const OUTCOME_LABELS = { win: '勝った側', lose: '負けた側' };

function scoreRuleText() {
  return `試合のスコア：与ダメ・デス・キルが、読み込んだ全データの「同じジョブで、同じく勝った（負けた）側」の中で下から何 % の位置か（0〜100、50 = 真ん中）。ジョブによって得意な数字が違うので、ジョブごとに比べます。そのジョブの記録がまだ ${MIN_JOB_ROWS} 件に満たないときは、同じ役割（DPS・タンク・ヒーラー）の中で比べます。比べる相手に自分の記録は入れません（自分のジョブなら、敵の同じジョブと比べることになります）。重み：${weightText(PERF_WEIGHTS, PERF_LABELS)}。* は役割も分からず全員の中で比べた参考値。`;
}

// 1 項目を「同じ役割の中でどのくらいの位置か」の文にする
function partText(x) {
  const label = PERF_LABELS[x.key].replace('（少ないほど良い）', '');
  const value = x.key === 'dmg' ? f.big(x.value) : x.value;
  const place = x.pct >= 50 ? `上位 ${Math.max(1, Math.round(100 - x.pct))}%` : `下位 ${Math.max(1, Math.round(x.pct))}%`;
  return `${label} ${value}（${place}）`;
}

// スコアの内訳：比べた相手と、項目ごとの位置
function scoreReasonRows(sc) {
  const sorted = [...sc.parts].sort((a, b) => b.pct - a.pct);
  const highs = sorted.filter((x) => x.pct >= 65);
  const lows = sorted.filter((x) => x.pct <= 35).reverse();
  return [
    { value: `スコア ${f.int(sc.score)}`, label: sc.basis === 'job' ? `全データの${OUTCOME_LABELS[sc.outcome]}の${jobName(sc.player.job)}（${sc.rows} 件）の中の位置`
      : sc.reliable ? `全データの${OUTCOME_LABELS[sc.outcome]}の${ROLE_LABELS[sc.role]}（${sc.rows} 件）の中の位置（このジョブの記録がまだ少ないため役割で比較）` : `ジョブ不明のため、${OUTCOME_LABELS[sc.outcome]}の全員（${sc.rows} 件）の中の位置（参考）` },
    highs.length ? { value: '良かった', label: highs.map(partText).join('、') } : null,
    lows.length ? { value: '低かった', label: lows.map(partText).join('、') } : null,
    !highs.length && !lows.length ? { value: '真ん中くらい', label: sorted.map(partText).join('、') } : null,
  ].filter(Boolean);
}

// その試合のメンバーから予想した勝率と、実際の結果
function forecastRow(m) {
  const expected = expectedWinRate(m, state.history);
  const luck = luckOf(expected, m.result);
  if (luck.kind === 'unknown') return null;
  return h('p', {
    class: `forecast ${luck.kind}`,
    title: '味方は「その人と組んだときの勝率」、敵は「その人が相手のときに勝てた率」を、'
      + '会った回数で重みを付けて平均したものです。この試合自体は数に入れていません'
      + '（入れると「勝った試合は勝てそうだった」と当たり前の答えになるため）。',
  },
    h('strong', {}, luck.label),
    h('span', { class: 'muted' },
      `　勝率予想 ${f.pct(expected.rate)}（普段の勝率 ${f.pct(expected.base)}）・${luck.note}`),
  );
}

const BEST_KEYS_NAMES = { k: 'キル', a: 'アシスト', dmg: '与ダメ', heal: '与ヒール', crystal: '移送時間' };
const BEST_KEYS = Object.keys(BEST_KEYS_NAMES);

function scoreboard(m) {
  const meta = [
    m.duration != null ? `経過時間 ${f.clock(m.duration)}` : null,
    m.rank?.before || m.rank?.after ? `${m.rank.before ?? '?'} → ${m.rank.after ?? '?'}` : null,
  ].filter(Boolean).join('・');
  const scored = new Map(scoreMatch(m, state.dist).map((x) => [x.player, x]));
  // 10 人の中で各列がいちばんの人（リザルト画面の MVP のように）。同じ値なら全員
  const best = {};
  for (const key of BEST_KEYS) {
    const top = Math.max(...m.players.map((p) => p[key] ?? -Infinity));
    best[key] = top > 0 ? top : null;
  }
  const cell = (p, key, text) => {
    const isBest = best[key] != null && p[key] === best[key];
    return h('td', { class: isBest ? 'num best' : 'num', title: isBest ? `10 人の中でいちばん（${BEST_KEYS_NAMES[key]}）` : null }, text);
  };
  return h('div', { class: 'scoreboard' },
    meta ? h('p', { class: 'muted' }, meta) : null,
    forecastRow(m),
    m.warnings.length ? h('ul', { class: 'warn-list' }, m.warnings.map((w) => h('li', {}, w))) : null,
    ...TEAMS.map((t) => {
      const team = m.teams[t];
      const mine = t === m.self.team;
      return h('div', { class: 'team' },
        h('div', { class: `team-head ${t}` },
          h('span', { class: `team-key ${t}`, 'aria-hidden': 'true' }),
          h('strong', {}, `チーム・${TEAM_NAMES[t]}`),
          h('span', { class: 'muted' }, mine ? '（味方）' : '（敵）'),
          resultBadge(team.result),
          h('span', { class: 'muted' }, `${team.progress != null ? `進行度 ${team.progress}%・` : ''}K ${team.k} / D ${team.d} / A ${team.a}`),
        ),
        h('div', { class: 'table-scroll' }, h('table', { class: 'data compact' },
          h('thead', {}, h('tr', {},
            h('th', {}, 'ジョブ'), h('th', {}, 'キャラクター'), h('th', {}, 'ワールド'), h('th', {}, '階級'),
            ...['K', 'D', 'A', '与ダメ', '被ダメ', '与ヒール', '移送', 'スコア'].map((c) => h('th', { class: 'num' }, c)),
            h('th', { class: 'num' }, '過去の対戦'),
          )),
          h('tbody', {}, m.players.filter((p) => p.team === t).map((p) => {
            const sc = scored.get(p);
            return h('tr', { class: p.self ? 'self' : '' },
              h("td", {}, jobChip(p.job, p.role)),
              h('td', {}, playerButton(p), p.self ? h('span', { class: 'you' }, '自分') : null),
              h('td', {}, p.world),
              h('td', {}, p.tier),
              cell(p, 'k', p.k),
              h('td', { class: 'num' }, p.d),
              cell(p, 'a', p.a),
              cell(p, 'dmg', f.big(p.dmg)),
              h('td', { class: 'num', title: f.int(p.taken) }, f.big(p.taken)),
              cell(p, 'heal', f.big(p.heal)),
              cell(p, 'crystal', f.clock(p.crystal)),
              h('td', { class: 'num' }, scoreCell(sc?.score, sc?.reliable, sc)),
              h('td', { class: 'num' }, pastCell(p)),
            );
          })),
        )),
      );
    }),
    h('p', { class: 'muted note' }, scoreRuleText(), h('br'), 'スコアをクリックすると、内訳（何が良くて何が低かったか）を表示します。色の付いた数字は、10 人の中でいちばんだったもの（キル・アシスト・与ダメ・与ヒール・移送）。'),
  );
}

// ---------- プレイヤー ----------

function relationText(g) {
  return g.relation === 'ally' ? '味方' : '敵';
}

// 並べ替え。選んだ項目そのままの順にする。
// 試合数が少ないときの偏りは、値を出すときに普段の勝率へ寄せて補正済みなので、
// ここで「3 試合以上の人を先に」といった並べ替えはしない（選んだ順にならず分かりにくいため）。
const desc = (get) => (a, b) => (get(b) ?? -Infinity) - (get(a) ?? -Infinity) || b.n - a.n;
const asc = (get) => (a, b) => (get(a) ?? Infinity) - (get(b) ?? Infinity) || b.n - a.n;
const PLAYER_SORTS = {
  n: { cmp: (a, b) => b.n - a.n || (b.score ?? 0) - (a.score ?? 0) },
  allyBest: { cmp: desc((p) => p.allyScore) },
  allyWorst: { cmp: asc((p) => p.allyScore) },
  index: { cmp: desc((p) => p.score) },
  indexLow: { cmp: asc((p) => p.score) },
  // この人の勝率：3 回以下しか会っていない人は偶然が大きい（2 回で 100% など）ので、後ろに回す
  winHigh: { cmp: (a, b) => trusted(b) - trusted(a) || b.theirWinRate - a.theirWinRate || b.n - a.n },
  winLow: { cmp: (a, b) => trusted(b) - trusted(a) || a.theirWinRate - b.theirWinRate || b.n - a.n },
};

// 4 回以上会っていれば、勝率に色を付けたり上に並べたりしてよい
const WINRATE_MIN_N = 4;
const trusted = (p) => (p.n >= WINRATE_MIN_N ? 1 : 0);

// この人の勝率のマス：スコアと同じ 5 段階の色。会った回数が少ないうちは色を付けない
// よく使うジョブ（2 つまで）。分からないジョブは数えない
function jobList(jobs) {
  const known = jobs.filter((j) => j.job && jobName(j.job) !== '不明').slice(0, 2);
  if (!known.length) return h('span', { class: 'muted' }, '–');
  return h('span', { class: 'job-list' }, known.map((j) => jobChip(j.job)));
}

function winRateCell(rate, n) {
  if (rate == null) return '–';
  const text = f.pct(rate);
  if (n < WINRATE_MIN_N) return h('span', { class: 'score ref', title: `${n} 回しか会っていないので参考` }, text);
  const pct = rate * 100;
  const band = pct >= 70 ? 'hi2' : pct >= 58 ? 'hi1' : pct > 42 ? 'mid' : pct > 30 ? 'lo1' : 'lo2';
  return h('span', { class: `score ${band}` }, text);
}


// スコアの決め方（プレイヤー欄の下に出す）
function indexExplanation() {
  return h('details', { class: 'explain' },
    h('summary', {}, 'スコアの決め方'),
    h('p', {}, scoreRuleText()),
    h('p', {}, `プレイヤーのスコア：その人の試合のスコアの平均（0〜100、ジョブが分かっている試合だけ）。1 試合だけの値は偶然が大きいので、${SCORE_PRIOR} 試合分の 50 を足して平均します。1 試合で 90 を出した人は 63、5 試合続けて 90 なら 79 になります。`),
    h('p', {}, '勝率はスコアに入れません。過去の記録で確かめたところ、その人と当たったときの勝ち負けは、次に当たったときの勝ち負けをほとんど言い当てられませんでした。'),
    h('p', {}, `この人の勝率：自分と当たった試合で、その人のチームが勝った割合（味方のときは自分も勝ち、敵のときは自分が負け）。会った回数が多いほど信頼できます（参考：3 回以下 / 中：4〜9 / 高：10 以上）。`),
    h('p', {}, `「組むと勝ちやすい順」の並べ替えは、組んだときの勝率を、試合数が少ないうちは普段の勝率に寄せて補正した値（${WINRATE_PRIOR} 試合分）で並べます。`),
  );
}

function renderPlayers() {
  const q = state.playerQuery.trim().toLowerCase();
  const all = [...state.history.values()];
  const list = (q
    ? all.filter((p) => p.name.toLowerCase().includes(q) || p.world.toLowerCase().includes(q))
    : all.filter((p) => p.n >= 2))
    .sort(PLAYER_SORTS[state.playerSort].cmp);
  const shown = list.slice(0, 50);

  $('#players-note').textContent = q
    ? `「${state.playerQuery}」に一致：${list.length} 人`
    : `2 回以上会ったプレイヤー：${list.length} 人（全 ${all.length} 人）`;

  if (!shown.length) {
    fill($('#players-list'), h('p', { class: 'muted' }, q ? '見つかりませんでした。' : 'まだ 2 回以上会ったプレイヤーはいません。'));
    return;
  }
  fill($('#players-list'), h('div', { class: 'table-scroll' }, h('table', { class: 'data players' },
    h('thead', {}, h('tr', {},
      h('th', {}, 'キャラクター'), h('th', {}, 'ワールド'), h('th', {}, 'よく使うジョブ'),
      h('th', { class: 'num' }, '会った回数'),
      h('th', { class: 'num', title: '自分と当たった試合で、この人のチームが勝った割合（味方・敵の両方）' }, 'この人の勝率'),
      h('th', { class: 'num', title: '試合のスコアの平均。回数が少ないうちは 50 に寄せる' }, 'スコア'),
    )),
    h('tbody', {}, shown.map((p) => h('tr', { class: 'clickable', tabindex: 0, onclick: () => openPlayer(p.key), onkeydown: (e) => { if (e.key === 'Enter') openPlayer(p.key); } },
      h('td', { class: 'player-name' }, p.name),
      h('td', {}, p.world),
      h('td', {}, jobList(p.jobs)),
      h('td', { class: 'num' }, p.n),
      h('td', { class: 'num', title: `味方 ${p.allyN} 試合・敵 ${p.enemyN} 試合` }, winRateCell(p.theirWinRate, p.n)),
      h('td', { class: 'num' }, scoreCell(p.score, p.scoreFair), h('span', { class: `conf c${p.confidence.level}`, title: `${p.confidence.label}（${p.n} 回）` })),
    ))),
  )), list.length > shown.length ? h('p', { class: 'muted' }, `ほか ${list.length - shown.length} 人。名前で検索してください。`) : null, indexExplanation());
}


function openPlayer(key) {
  const p = state.history.get(key);
  if (!p) return;
  const dlg = $('#player-dialog');
  const verdict = p.confidence.level === 1
    ? `${p.n} 回だけなので、まだ参考程度です。`
    : (p.score >= 75 ? 'かなり強めです。'
      : p.score >= 55 ? '平均より少し上です。'
      : p.score >= 45 ? '平均くらいです。'
      : p.score >= 25 ? '平均より少し下です。'
      : 'かなり弱めです。') + `（${p.confidence.label}・${p.n} 回）`;

  fill(dlg.querySelector('.dialog-body'), 
    h('div', { class: 'dialog-head' },
      h('div', {},
        h('h2', {}, p.name),
        h('p', { class: 'muted' }, `${p.world}・${p.tier || '階級不明'}・${p.jobs.map((j) => `${jobName(j.job)} ${j.n}`).join('、')}`),
      ),
      h('button', { type: 'button', class: 'icon', 'aria-label': '閉じる', onclick: () => dlg.close() }, '×'),
    ),
    h('div', { class: 'stats small' },
      kpi('スコア', f.int(p.score), p.scoreFair ? verdict : `${verdict}　ジョブが分からないため参考値`),
      kpi('会った回数', `${p.n} 回`, `味方 ${p.allyN}・敵 ${p.enemyN}`),
      kpi('この人の勝率', f.pct(p.theirWinRate),
        `味方のとき ${p.allyN ? `${f.pct(p.allyWinRate)}（${p.allyN} 試合）` : '–'}・敵のとき ${p.enemyN ? `${f.pct(p.enemyLossRate)}（${p.enemyN} 試合）` : '–'}`),
      kpi('平均 K / D / A', `${f.dec(p.avg.k)} / ${f.dec(p.avg.d)} / ${f.dec(p.avg.a)}`),
    ),
    h('h3', {}, '出会った試合'),
    h('div', { class: 'table-scroll' }, h('table', { class: 'data compact' },
      h('thead', {}, h('tr', {},
        h('th', {}, '日時'), h('th', {}, '関係'), h('th', {}, '自分の結果'), h('th', {}, 'ジョブ'), h('th', {}, 'マップ'),
        h('th', { class: 'num' }, 'K / D / A'), h('th', { class: 'num' }, '与ダメ'), h('th', { class: 'num' }, '与ヒール'),
        h('th', { class: 'num' }, 'スコア'),
      )),
      h('tbody', {}, p.games.map((g) => h('tr', { class: 'clickable', tabindex: 0, onclick: () => showMatch(g.match.id) },
        h('td', {}, f.dateTime(g.match.time)),
        h('td', {}, relationText(g)),
        h('td', {}, resultBadge(g.match.result)),
        h("td", {}, jobChip(g.player.job, g.player.role)),
        h('td', {}, g.match.map ?? '不明'),
        h('td', { class: 'num' }, `${g.player.k} / ${g.player.d} / ${g.player.a}`),
        h('td', { class: 'num' }, f.big(g.player.dmg)),
        h('td', { class: 'num' }, f.big(g.player.heal)),
        h('td', { class: 'num' }, scoreCell(g.score, g.reliable, g.detail)),
      ))),
    )),
    h('p', { class: 'muted note' }, '行をクリックすると、その試合の内容をこの上に出します。'),
  );
  raise(dlg);
}

// 開いているものより上に出す（プレイヤー → 試合 → プレイヤー … と重ねられるように）
function raise(dlg) {
  if (dlg.open) dlg.close();
  dlg.showModal();
}

// 試合の内容を、いまの画面の上にそのまま出す
function showMatch(id) {
  const m = state.matches.find((x) => x.id === id);
  if (!m) return;
  const dlg = $('#match-dialog');
  fill(dlg.querySelector('.dialog-body'), 
    h('div', { class: 'dialog-head' },
      h('div', {},
        h('h2', {}, `${f.dateTime(m.time)}　${RESULT_NAMES[m.result]}`),
        h('p', { class: 'muted' }, [m.map ?? 'マップ不明', jobName(m.self.job, m.self.role)].join('・')),
      ),
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', onclick: () => openInList(id) }, '試合一覧で見る'),
        h('button', { type: 'button', class: 'icon', 'aria-label': '閉じる', onclick: () => dlg.close() }, '×'),
      ),
    ),
    scoreboard(m),
    editBox(m),
  );
  raise(dlg);
}

// 勝ち負けを直す。元の記録は残したまま、直した内容だけを保存する
function editBox(m) {
  const edits = m.edits ?? {};
  const toggle = async (kind) => {
    const next = { ...edits, [kind]: !edits[kind] };
    await setEdits(m.id, hasEdits(next) ? next : null);
    await reload();
    showMatch(m.id);
  };
  return h('details', { class: 'explain edit-box', open: hasEdits(edits) },
    h('summary', {}, hasEdits(edits) ? '勝ち負けを直しました' : '勝ち負けが間違っているとき'),
    h('p', { class: 'muted' }, '読み取りが間違っていたときに、ここで直せます。直した内容はこのブラウザに保存され、エクスポートにも入ります。'
      + 'もう一度押すと元に戻ります。'),
    h('div', { class: 'edit-actions' }, Object.entries(EDIT_KINDS).map(([kind, { label, note }]) =>
      h('button', { type: 'button', class: edits[kind] ? '' : 'secondary', 'aria-pressed': String(Boolean(edits[kind])), title: note, onclick: () => toggle(kind) },
        edits[kind] ? `${label}（直し済み・押すと戻す）` : label))),
    h('ul', { class: 'muted' }, Object.values(EDIT_KINDS).map(({ label, note }) => h('li', {}, `${label}：${note}`))),
  );
}

// 試合一覧のタブに移って、その試合の行まで動かす（行は押すとまたポップアップで開く）
function openInList(id) {
  $('#match-dialog').close();
  $('#player-dialog').close();
  state.filter = { ...state.filter, days: 0, job: '' };
  state.openMatch = id;
  setTab('matches', { push: true, rerender: false });
  const idx = state.matches.findIndex((m) => m.id === id);
  state.listLimit = Math.max(PAGE_SIZE, Math.ceil((idx + 1) / PAGE_SIZE) * PAGE_SIZE);
  render();
  document.querySelector('.match-row.open')?.scrollIntoView({ block: 'center' });
}

// ---------- 操作 ----------

const THEMES = ['light', 'dark'];

function setupTheme() {
  // ホワイトとブラックの 2 種類。選んだものはこのブラウザに覚えておく（前に選んだミントはホワイトになる）
  const root = document.documentElement;
  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch { /* 保存できなくても動く */ }
  root.dataset.theme = THEMES.includes(saved) ? saved : 'light';
  const select = $('#theme');
  select.value = root.dataset.theme;
  select.addEventListener('change', () => {
    root.dataset.theme = select.value;
    try { localStorage.setItem('theme', select.value); } catch { /* 同上 */ }
    render();
  });
}

// キャプチャツールのダウンロード：exe の名前に版の番号が付く（ConflictRecordCapture_ver0.8.0.exe）ので、
// 決まった URL では指せない。開いたときに最新のリリースから exe を探してボタンに入れる。
// 探せなかったとき（通信できない・回数制限など）は、ボタンはリリースのページを開くだけ。
const RELEASE_API = 'https://api.github.com/repos/u2kura-labo/uni-cr-run/releases/latest';

async function setupToolDownload() {
  const links = document.querySelectorAll('a.tool-download');
  if (!links.length) return;
  try {
    const res = await fetch(RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) return;
    const release = await res.json();
    const exe = (release.assets ?? []).find((a) => /\.exe$/i.test(a.name));
    if (!exe) return;
    const version = String(release.tag_name ?? '').replace(/^tool-v/, '');
    for (const a of links) {
      a.href = exe.browser_download_url;
      if (version) a.title = `${a.title || 'キャプチャツール'}（ver${version}）`;
    }
  } catch { /* リリースのページを開くままにする */ }
}

function setupImport() {
  const input = $('#file');
  input.addEventListener('change', async () => {
    await importFiles([...input.files]);
    input.value = '';
  });
  for (const btn of document.querySelectorAll('[data-pick-file]')) {
    btn.addEventListener('click', () => input.click());
  }

  let depth = 0;
  const overlay = $('#drop-overlay');
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    depth++;
    overlay.hidden = false;
  });
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) overlay.hidden = true;
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) await importFiles(files);
  });

  $('#sample').addEventListener('click', importSample);

  $('#export').addEventListener('click', exportAll);

  $('#clear').addEventListener('click', async () => {
    if (!confirm('このブラウザに保存した試合データをすべて削除します。元の JSONL ファイルは消えません。よろしいですか？')) return;
    await clearAll();
    state.openMatch = null;
    state.listLimit = PAGE_SIZE;
    showNotice('保存していたデータを削除しました。');
    await reload();
  });
}

function setupFilters() {
  $('#filter-char').addEventListener('change', (e) => {
    state.filter.char = e.target.value;
    try { localStorage.setItem('char', state.filter.char); } catch { /* 覚えられなくても動く */ }
    state.listLimit = PAGE_SIZE;
    state.openMatch = null;
    render();
  });
  $('#filter-days').addEventListener('change', (e) => {
    state.filter.days = Number(e.target.value);
    state.listLimit = PAGE_SIZE;
    render();
  });
  $('#filter-job').addEventListener('change', (e) => {
    state.filter.job = e.target.value;
    state.listLimit = PAGE_SIZE;
    render();
  });
}

// ---------- タブ ----------

// タブを切り替える。選んだタブは URL（#matches など）とこのブラウザに覚えておく
function setTab(name, { push = true, rerender = true } = {}) {
  if (!TABS.includes(name)) name = 'overview';
  state.tab = name;
  for (const btn of document.querySelectorAll('.tab')) {
    const on = btn.dataset.tab === name;
    btn.setAttribute('aria-selected', String(on));
    btn.tabIndex = on ? 0 : -1;
  }
  for (const panel of document.querySelectorAll('.tab-panel')) panel.hidden = panel.dataset.tab !== name;
  try { localStorage.setItem('tab', name); } catch { /* 覚えられなくても動く */ }
  const hash = `#${name}`;
  if (location.hash !== hash) {
    if (push) history.pushState(null, '', hash);
    else history.replaceState(null, '', hash);
  }
  // 隠れていたタブのグラフは幅が 0 で描かれているので、表示してから描き直す
  if (rerender) render();
}

function setupTabs() {
  const tabs = [...document.querySelectorAll('.tab')];
  for (const btn of tabs) {
    btn.addEventListener('click', () => setTab(btn.dataset.tab));
    btn.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(btn);
      const next = e.key === 'ArrowRight' ? tabs[(i + 1) % tabs.length] : e.key === 'ArrowLeft' ? tabs[(i - 1 + tabs.length) % tabs.length] : null;
      if (!next) return;
      e.preventDefault();
      next.focus();
      setTab(next.dataset.tab);
    });
  }
  window.addEventListener('popstate', () => setTab(location.hash.slice(1), { push: false }));

  let saved = null;
  try { saved = localStorage.getItem('tab'); } catch { /* 同上 */ }
  const fromUrl = location.hash.slice(1);
  setTab(TABS.includes(fromUrl) ? fromUrl : saved, { push: false, rerender: false });
}

function setupPlayers() {
  $('#player-sort').addEventListener('change', (e) => {
    state.playerSort = e.target.value;
    renderPlayers();
  });
  $('#player-search').addEventListener('input', (e) => {
    state.playerQuery = e.target.value;
    renderPlayers();
  });
  // 背景をクリックしたら閉じる
  for (const dlg of [$('#player-dialog'), $('#match-dialog')]) {
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  }
}

function setupResize() {
  let last = 0;
  new ResizeObserver(([entry]) => {
    const w = Math.round(entry.contentRect.width);
    if (w === last) return;
    last = w;
    if (state.matches.length) render();
  }).observe($('main'));
}

setupTheme();
setupToolDownload();
setupImport();
setupFilters();
setupTabs();
setupPlayers();
setupResize();
reload()
  .then(() => {
    // ?demo：保存データが空なら、サンプルを読み込んだ状態で開く（見た目の確認用）
    if (new URLSearchParams(location.search).has('demo') && state.matches.length === 0) return importSample();
  })
  .catch((err) => showNotice(`保存データを開けませんでした：${err.message}`));
