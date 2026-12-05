// 集計。入力はすべて normalizeMatch() 済みの試合。
import { roleGroup } from './jobs.js';

export const METRICS = [
  { key: 'k', label: 'キル', format: 'dec' },
  { key: 'd', label: 'デス', format: 'dec' },
  { key: 'a', label: 'アシスト', format: 'dec' },
  { key: 'dmg', label: '与ダメージ', format: 'big' },
  { key: 'taken', label: '被ダメージ', format: 'big' },
  { key: 'heal', label: '与ヒール', format: 'big' },
  { key: 'crystal', label: '移送時間', format: 'clock' },
];

const DAY = 24 * 60 * 60 * 1000;

// 自分のキャラクター（複数キャラで遊んでいる場合の見分け）
export function selfKey(m) {
  return `${m.self.name}@${m.self.world}`;
}

export function applyFilter(matches, { days, job, char, now = Date.now() }) {
  return matches.filter((m) => {
    if (char && selfKey(m) !== char) return false;
    if (days && m.time < now - days * DAY) return false;
    // job が '-' のときは「ジョブ不明」の試合
    if (job && (m.self.job ?? '-') !== job) return false;
    return true;
  });
}

function mean(values) {
  const xs = values.filter((v) => v != null);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

export function summary(matches) {
  const n = matches.length;
  const wins = matches.filter((m) => m.result === 'win').length;
  const avg = {};
  for (const { key } of METRICS) avg[key] = mean(matches.map((m) => m.self[key]));
  return { n, wins, winRate: n ? wins / n : null, avg };
}

// 古い順に並べて、直近 window 試合の勝率を1試合ずつ出す。
export function rollingWinRate(matches, window) {
  const sorted = [...matches].sort((a, b) => a.time - b.time);
  const out = [];
  let wins = 0;
  sorted.forEach((m, i) => {
    if (m.result === 'win') wins++;
    if (i >= window && sorted[i - window].result === 'win') wins--;
    const size = Math.min(i + 1, window);
    out.push({ index: i + 1, match: m, rate: wins / size, size });
  });
  return out;
}

// key(match) ごとにまとめた成績。試合数の多い順。
export function groupBy(matches, key) {
  const groups = new Map();
  for (const m of matches) {
    const k = key(m);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(m);
  }
  return [...groups.entries()]
    .map(([k, ms]) => ({ key: k, ...summary(ms) }))
    .sort((a, b) => b.n - a.n || String(a.key).localeCompare(String(b.key)));
}

// ---------- ランク ----------

export const TIER_ORDER = ['ブロンズ', 'シルバー', 'ゴールド', 'プラチナ', 'ダイヤモンド', 'クリスタル'];

// "ダイヤモンド5★★★" → "ダイヤモンド"。読めなければ null。
export function tierOf(rankText) {
  if (typeof rankText !== 'string') return null;
  const hit = TIER_ORDER.find((t) => rankText.startsWith(t));
  return hit ?? null;
}

// 試合前のランクの段階ごとの成績。ランクの低い順。
export function byTier(matches) {
  const groups = groupBy(matches, (m) => tierOf(m.rank?.before) ?? '');
  const order = (k) => (k ? TIER_ORDER.indexOf(k) : TIER_ORDER.length);
  return groups.sort((a, b) => order(a.key) - order(b.key));
}

// ---------- スコア ----------
//
// 1 試合のスコア：与ダメ・デス・キルが、読み込んだ全データの全プレイヤーのうち
// 「同じジョブで、同じく勝った（負けた）側」の中で、下から何 % の位置か（0〜100、50 が真ん中）。
// デスは少ないほど高い。
//
// 同じジョブで比べるのは、ジョブによって得意な数字が違うため（召喚士は与ダメが高く出やすい、モンクはキルを取りやすい など）。
// そのジョブの記録がまだ少ないときは、同じ役割（DPS・タンク・ヒーラー）の中で比べる。
//
// 勝った側・負けた側で分けて比べるのは、キルやデスはチームが勝ったかどうかで大きく変わるため。
// 分けないと「勝ったチームにいた人」が強く見えるだけになる。
// アシストはチーム全体の動きでほぼ決まり、同じ人でも試合ごとにばらばらなので使わない。
//
// プレイヤーのスコア：その人の試合のスコアの平均を、会った回数が少ないうちは 50 に寄せたもの。
// 勝率は入れない（過去の記録で確かめたところ、次の試合の勝ち負けをほとんど言い当てられなかったため）。

export const PERF_WEIGHTS = { dmg: 0.5, d: 0.25, k: 0.25 };
// 試合のスコアの平均を 50 に寄せる強さ（何試合ぶんの 50 を足すか）。
// 同じ人の試合どうしのスコアの似かたから決めた（1 試合だけだと、半分以上が偶然）
export const SCORE_PRIOR = 2;
// 少ないほど良い項目
const LOWER_IS_BETTER = new Set(['d']);
// 比べる相手（同じ役割・同じ勝ち負け）がこれより少ないときは、役割で分けずに全員の中の位置にする（参考値）
const MIN_ROLE_ROWS = 20;
// 同じジョブ・同じ勝ち負けの記録がこれだけあれば、ジョブの中で比べる（足りなければ役割の中で比べる）
export const MIN_JOB_ROWS = 15;

export const ROLE_LABELS = { dps: 'DPS', healer: 'ヒーラー', tank: 'タンク', unknown: '全員' };

export function playerKey(p) {
  return `${p.name}@${p.world}`;
}

// その人のチームが勝ったか
export function playerWon(m, p) {
  return (p.team === m.self.team) === (m.result === 'win');
}

const outcomeOf = (m, p) => (playerWon(m, p) ? 'win' : 'lose');

// 全試合・全プレイヤーの値を、ジョブ・役割（と全員）× 勝ち負けごとに並べておく。
//
// 自分の行は入れない。自分は毎試合いるので、入れると比べる相手の大半が自分になり、
// 「自分を自分と比べる」だけになる。とくに自分のジョブは、同じチームに同じジョブが入れないので、
// 自分以外は必ず敵になり、自分の数字ばかりに偏る。比べる相手は、ほかのプレイヤーだけにする。
export function buildDistribution(matches) {
  const groups = { jobs: {} };
  for (const role of ['dps', 'healer', 'tank', 'unknown']) groups[role] = { win: {}, lose: {} };
  for (const m of matches) {
    for (const p of m.players) {
      if (p.self) continue;
      const role = roleGroup(p.job, p.role);
      const out = outcomeOf(m, p);
      const job = p.job ? (groups.jobs[p.job] ??= { win: {}, lose: {} }) : null;
      for (const key of Object.keys(PERF_WEIGHTS)) {
        if (p[key] == null) continue;
        (groups.unknown[out][key] ??= []).push(p[key]);
        if (role) (groups[role][out][key] ??= []).push(p[key]);
        if (job) (job[out][key] ??= []).push(p[key]);
      }
    }
  }
  const sortAll = (g) => {
    for (const byKey of Object.values(g)) for (const key of Object.keys(byKey)) byKey[key].sort((x, y) => x - y);
  };
  for (const [name, g] of Object.entries(groups)) {
    if (name === 'jobs') Object.values(g).forEach(sortAll);
    else sortAll(g);
  }
  return groups;
}

// sorted の中で v が下から何 % の位置か（同じ値は半分ずつ数える）
function percentile(sorted, v) {
  if (!sorted?.length) return null;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; }
  const below = lo;
  hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] <= v) lo = mid + 1; else hi = mid; }
  const equal = lo - below;
  return ((below + equal / 2) / sorted.length) * 100;
}

// その試合の全員の成績（0〜100）と内訳。
// reliable：役割かジョブが分かっていて、比べる相手の記録が十分にある（= 同じ役割・ジョブの中の位置を出せた）
// basis：何の中で比べたか（'job' 同じジョブ / 'role' 同じ役割 / 'all' 全員）
export function scoreMatch(m, dist) {
  return m.players.map((p) => {
    const role = roleGroup(p.job, p.role);
    const outcome = outcomeOf(m, p);
    const byJob = p.job ? dist.jobs?.[p.job]?.[outcome] : null;
    const basis = (byJob?.dmg?.length ?? 0) >= MIN_JOB_ROWS ? 'job'
      : role && (dist[role][outcome].dmg?.length ?? 0) >= MIN_ROLE_ROWS ? 'role'
      : 'all';
    const reliable = basis !== 'all';
    const group = basis === 'job' ? byJob : dist[basis === 'role' ? role : 'unknown'][outcome];
    const parts = [];
    for (const [key, weight] of Object.entries(PERF_WEIGHTS)) {
      const pct = p[key] == null ? null : percentile(group[key], p[key]);
      if (pct == null) continue;
      parts.push({ key, weight, value: p[key], pct: LOWER_IS_BETTER.has(key) ? 100 - pct : pct });
    }
    const wsum = parts.reduce((acc, x) => acc + x.weight, 0);
    const score = wsum ? parts.reduce((acc, x) => acc + x.weight * x.pct, 0) / wsum : null;
    return { player: p, role: reliable ? role : 'unknown', basis, outcome, reliable, score, parts, rows: group.dmg?.length ?? 0 };
  });
}

export function selfScore(m, dist) {
  return scoreMatch(m, dist).find((x) => x.player.self);
}

// ---------- プレイヤーの記録（過去の試合の積み重ね） ----------

// 組んだときの勝率は、試合数が少ないうちは偶然が大きいので、普段の勝率に寄せて補正する。
// 補正後 =（勝ち + 普段の勝率 × PRIOR）÷（試合数 + PRIOR）。試合数が増えるほど実際の値に近づく。
export const WINRATE_PRIOR = 4;

// 会った回数による信頼度
export function confidenceOf(n) {
  if (n >= 10) return { level: 3, label: '信頼度 高' };
  if (n >= 4) return { level: 2, label: '信頼度 中' };
  return { level: 1, label: '参考' };
}

function adjustedRate(wins, n, prior) {
  return (wins + prior * WINRATE_PRIOR) / (n + WINRATE_PRIOR);
}

// 自分以外のプレイヤーごとの、自分との対戦履歴と評価。
export function buildPlayerHistory(matches, dist) {
  const history = new Map();
  const myWinRate = matches.length ? matches.filter((m) => m.result === 'win').length / matches.length : 0.5;
  for (const m of matches) {
    for (const s of scoreMatch(m, dist)) {
      const p = s.player;
      if (p.self || !p.name) continue;
      const key = playerKey(p);
      if (!history.has(key)) history.set(key, { key, name: p.name, world: p.world, games: [] });
      history.get(key).games.push({
        match: m,
        player: p,
        score: s.score,
        reliable: s.reliable,
        detail: s,
        relation: p.team === m.self.team ? 'ally' : 'enemy',
      });
    }
  }
  for (const h of history.values()) {
    h.games.sort((a, b) => b.match.time - a.match.time);
    const ally = h.games.filter((g) => g.relation === 'ally');
    const enemy = h.games.filter((g) => g.relation === 'enemy');
    const allyWins = ally.filter((g) => g.match.result === 'win').length;
    const enemyLosses = enemy.filter((g) => g.match.result === 'lose').length;
    const jobs = new Map();
    for (const g of h.games) {
      const j = g.player.job ?? '';
      jobs.set(j, (jobs.get(j) ?? 0) + 1);
    }
    // 同じ役割の中で比べられた試合だけを使う（なければ参考として全試合）
    const fair = h.games.filter((g) => g.reliable && g.score != null);
    const scored = fair.length ? fair : h.games.filter((g) => g.score != null);
    // スコア：試合のスコアの平均を、試合数が少ないうちは 50 に寄せる
    const sum = scored.reduce((acc, g) => acc + g.score, 0);
    const score = scored.length ? (sum + 50 * SCORE_PRIOR) / (scored.length + SCORE_PRIOR) : null;
    // 組んだときの勝率（補正後、0〜100）。「組むと勝ちやすい順」の並べ替えに使う
    const allyScore = ally.length ? adjustedRate(allyWins, ally.length, myWinRate) * 100 : null;
    Object.assign(h, {
      n: h.games.length,
      allyN: ally.length,
      enemyN: enemy.length,
      allyWins,
      enemyLosses,
      myWinRate,
      allyWinRate: ally.length ? allyWins / ally.length : null,
      enemyLossRate: enemy.length ? enemyLosses / enemy.length : null,
      // 自分と当たった試合で、この人が勝った割合（味方なら自分の勝ち、敵なら自分の負け）。表示用で、スコアには使わない
      theirWinRate: h.games.length ? (allyWins + enemyLosses) / h.games.length : null,
      allyScore,
      score,
      // ジョブが分かっていて、同じ役割の中で比べられた試合があるか（ないときのスコアは参考値）
      scoreFair: fair.length > 0,
      confidence: confidenceOf(h.games.length),
      jobs: [...jobs.entries()].sort((a, b) => b[1] - a[1]).map(([job, n]) => ({ job: job || null, n })),
      tier: h.games[0].player.tier,
      avg: Object.fromEntries(METRICS.map(({ key }) => [key, mean(h.games.map((g) => g.player[key]))])),
    });
  }
  return history;
}

// ---------- 顔ぶれからの勝率の見込み ----------

// この顔ぶれなら、どれくらい勝てそうだったか。
//
// 味方については「その人と組んだときの勝率」、敵については「その人が敵だったときに勝てた率」を、
// 会った回数で重みを付けて平均する。回数が少ない人は、値を出す時点で普段の勝率に寄せてあるので、
// 情報が無いほど「普段の勝率」に近づく。
//
// 大事なのは、その試合自体を数に入れないこと（勝った試合の味方は勝率が上がるので、
// そのまま使うと「勝った試合は勝てそうだった」と当たり前の答えしか出ない）。
export function expectedWinRate(m, history) {
  let sum = 0;
  let weight = 0;
  let base = 0.5;
  for (const p of m.players) {
    if (p.self) continue;
    const h = history.get(playerKey(p));
    if (!h) continue;
    base = h.myWinRate;
    const ally = p.team === m.self.team;
    // この試合ぶんを引く
    const n = (ally ? h.allyN : h.enemyN) - 1;
    if (n < 1) continue;
    const hits = ally
      ? h.allyWins - (m.result === 'win' ? 1 : 0)
      : h.enemyLosses - (m.result === 'lose' ? 1 : 0);
    const prior = ally ? h.myWinRate : 1 - h.myWinRate;
    const rate = (hits + prior * WINRATE_PRIOR) / (n + WINRATE_PRIOR);
    sum += (ally ? rate : 1 - rate) * n;
    weight += n;
  }
  return { rate: weight ? sum / weight : base, base, known: weight };
}

// 見込みと実際のくいちがい。勝って当たり前だったのか、拾ったのか、取りこぼしたのか。
export function luckOf(expected, result) {
  const won = result === 'win';
  const diff = (won ? 1 : 0) - expected.rate;
  if (expected.known < 3) {
    return { diff, label: '判定できません', note: 'メンバーの情報がまだ足りません', kind: 'unknown' };
  }
  if (expected.rate >= 0.58) {
    return won
      ? { diff, label: '順当な勝ち', note: '勝ちやすいメンバーでした', kind: 'expected' }
      : { diff, label: '取りこぼし', note: '勝ちやすいメンバーなのに負けました', kind: 'bad' };
  }
  if (expected.rate <= 0.42) {
    return won
      ? { diff, label: '拾った勝ち', note: '負けやすいメンバーでしたが勝ちました', kind: 'good' }
      : { diff, label: '順当な負け', note: '負けやすいメンバーでした', kind: 'expected' };
  }
  return won
    ? { diff, label: '五分の勝ち', note: 'どちらに転んでもおかしくないメンバーでした', kind: 'even' }
    : { diff, label: '五分の負け', note: 'どちらに転んでもおかしくないメンバーでした', kind: 'even' };
}

// 全試合ぶんの「見込みと実際の差」。プラスなら顔ぶれの見込みより勝てている。
export function luckBalance(matches, history) {
  const rows = matches
    .map((m) => ({ m, expected: expectedWinRate(m, history) }))
    .filter((x) => x.expected.known >= 3);
  if (!rows.length) return null;
  const actual = rows.filter((x) => x.m.result === 'win').length / rows.length;
  const predicted = mean(rows.map((x) => x.expected.rate));
  return { n: rows.length, actual, predicted, diff: actual - predicted };
}

// 自分と「同じジョブの他のプレイヤー」の比較。
// 同ジョブ平均は、自分がそのジョブで出た試合ごとに、そのジョブの他人の平均を当てはめて平均したもの。
// こうすると、複数のジョブを混ぜて見ても、ジョブの構成の違いで差が出ない。
export function peerComparison(matches) {
  const peers = new Map(); // job -> metric -> values[]
  for (const m of matches) {
    for (const p of m.players) {
      if (p.self || !p.job) continue;
      if (!peers.has(p.job)) peers.set(p.job, {});
      const byMetric = peers.get(p.job);
      for (const { key } of METRICS) {
        if (p[key] == null) continue;
        (byMetric[key] ??= []).push(p[key]);
      }
    }
  }
  const peerMean = new Map();
  for (const [job, byMetric] of peers) {
    const means = {};
    for (const { key } of METRICS) means[key] = mean(byMetric[key] ?? []);
    peerMean.set(job, { means, count: byMetric.k?.length ?? 0 });
  }

  let usedMatches = 0;
  let peerSamples = 0;
  const rows = METRICS.map((metric) => {
    const selfVals = [];
    const peerVals = [];
    for (const m of matches) {
      const pm = m.self.job && peerMean.get(m.self.job);
      if (!pm || pm.means[metric.key] == null || m.self[metric.key] == null) continue;
      selfVals.push(m.self[metric.key]);
      peerVals.push(pm.means[metric.key]);
    }
    const selfAvg = mean(selfVals);
    const peerAvg = mean(peerVals);
    return {
      ...metric,
      selfAvg,
      peerAvg,
      diff: selfAvg != null && peerAvg ? selfAvg / peerAvg - 1 : null,
      n: selfVals.length,
    };
  });

  for (const m of matches) {
    const pm = m.self.job && peerMean.get(m.self.job);
    if (pm) {
      usedMatches++;
      peerSamples += pm.count;
    }
  }
  return { rows, usedMatches, peerSamples };
}

// ---------- 偶然の範囲 ----------

// 勝率 p の試合を n 回、毎回独立にやったとき、勝率が入る範囲（真ん中の level 割）。
// 「この棒の高さは、偶然でもこのくらいはぶれる」を見せるのに使う。二項分布をそのまま数える。
export function chanceRange(n, p, level = 0.9) {
  if (!n || p == null) return null;
  const tail = (1 - level) / 2;
  const logFact = [0];
  for (let i = 1; i <= n; i++) logFact[i] = logFact[i - 1] + Math.log(i);
  const pmf = (k) => {
    if (p <= 0) return k === 0 ? 1 : 0;
    if (p >= 1) return k === n ? 1 : 0;
    return Math.exp(logFact[n] - logFact[k] - logFact[n - k] + k * Math.log(p) + (n - k) * Math.log(1 - p));
  };
  let lo = 0;
  let hi = n;
  let acc = 0;
  for (let k = 0; k <= n; k++) {
    acc += pmf(k);
    if (acc > tail) { lo = k; break; }
  }
  acc = 0;
  for (let k = n; k >= 0; k--) {
    acc += pmf(k);
    if (acc > tail) { hi = k; break; }
  }
  return [lo / n, hi / n];
}
