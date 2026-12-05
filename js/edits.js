// 画面から直した内容。元の記録（raw）は書き換えず、直した内容（edits）を別に持っておき、読み出すたびに当てる。
// こうすると、同じファイルを読み込み直して記録が新しくなっても、直した内容は消えない。
//
// 直し方は 2 つ。どちらも自分の勝ち負けが反対になる。
// - swapTeams：味方と敵が逆に記録されていた（チームの色を取り違えた）。全員のチームを入れ替える。
//              チームの勝敗と進行度はチーム名から読んでいるので正しく、そのまま
// - swapResult：味方・敵は合っていて、勝ち負けだけが逆。両チームの勝敗を入れ替える

export const EDIT_KINDS = {
  swapTeams: { label: '味方と敵が逆', note: '名前の並び（どっちが味方か）が間違っているとき。全員のチームを入れ替えます' },
  swapResult: { label: '勝ち負けだけ逆', note: '味方・敵は合っていて、勝ち負けだけが間違っているとき' },
};

const other = (t) => (t === 'astra' ? 'umbra' : 'astra');

export function applyEdits(raw, edits) {
  if (!edits || (!edits.swapTeams && !edits.swapResult)) return raw;
  const out = structuredClone(raw);
  if (edits.swapTeams) {
    for (const p of out.players ?? []) p.team = other(p.team);
    const { astra, umbra } = out.teams ?? {};
    if (astra && umbra) {
      for (const k of ['k', 'd', 'a']) [astra[k], umbra[k]] = [umbra[k], astra[k]];
    }
  }
  if (edits.swapResult) {
    const { astra, umbra } = out.teams ?? {};
    if (astra && umbra) [astra.result, umbra.result] = [umbra.result, astra.result];
  }
  return out;
}

export function hasEdits(edits) {
  return Boolean(edits?.swapTeams || edits?.swapResult);
}
