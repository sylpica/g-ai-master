import { describe, it, expect } from 'vitest';
import { publishedQuestions } from '../../src/data/questions';
import type { Question } from '../../src/types';

// 二重監査（Claude Code側, 2026-11-03）: 正答の手がかり（作問上の偏り）の検出。
// 監査開始時点では 300/315問が「正答＝唯一最長の選択肢」で、最長の選択肢を選ぶだけで約95%正答できた。
// 誤答選択肢を全問書き換えた後の回帰テスト。詳細: docs/AUDIT_DUAL_CLAUDE_CODE.md, docs/AUDIT_ANSWER_CUES.md
const len = (s: string) => [...s].length;
const singles = (qs: Question[]) => qs.filter((q) => q.type === 'single');

/** 「最も長い選択肢を選ぶ」戦略の得点（同じ長さなら先頭を選ぶ） */
export function longestChoiceScore(qs = publishedQuestions): number {
  const s = singles(qs);
  return s.filter((q) => { const l = q.choices.map(len); return l.indexOf(Math.max(...l)) === q.answer[0]; }).length / s.length;
}
/** 「最も短い選択肢を選ぶ」戦略の得点（書き換えで逆向きの手がかりを作っていないかの確認） */
export function shortestChoiceScore(qs = publishedQuestions): number {
  const s = singles(qs);
  return s.filter((q) => { const l = q.choices.map(len); return l.indexOf(Math.min(...l)) === q.answer[0]; }).length / s.length;
}
// 「絶対値」「できるだけ」「どれだけ」「1つだけ」などの非断定の用法は除外する
const ABSOLUTE = /(?<!でき|どれ|1つ|これ|それ)(必ず|常に|のみ|一切|全く|決して|だけ)|(?<![「」])すべて(?!の」)/;
export function absoluteWordRates(qs = publishedQuestions): { correct: number; wrong: number } {
  let c = 0; let w = 0; let nw = 0; const s = singles(qs);
  for (const q of s) q.choices.forEach((x, i) => { if (i === q.answer[0]) { if (ABSOLUTE.test(x)) c++; } else { nw++; if (ABSOLUTE.test(x)) w++; } });
  return { correct: c / s.length, wrong: w / nw };
}

describe('正答の手がかり（作問上の偏り）', () => {
  it('「最長の選択肢＝正答」戦略の得点が偶然の水準（約25%）を大きく超えない', () => {
    expect(longestChoiceScore()).toBeLessThan(0.3);
  });
  it('「最短の選択肢＝正答」戦略の得点も偶然の水準を大きく超えない', () => {
    expect(shortestChoiceScore()).toBeLessThan(0.3);
  });
  it('どの章でも「最長＝正答」戦略が4割に届かない', () => {
    const chapters = [...new Set(publishedQuestions.filter((q) => q.mode === 'g').map((q) => q.syllabusId))];
    for (const ch of chapters) expect(longestChoiceScore(publishedQuestions.filter((q) => q.syllabusId === ch)), ch).toBeLessThan(0.4);
  });
  it('断定語（必ず・常に・のみ等）が誤答側に偏りすぎていない', () => {
    const r = absoluteWordRates();
    expect(r.wrong - r.correct).toBeLessThan(0.15);
  });
});

// 追加要件 N6／N11（2026-12-10 横展開）の回帰ゲート。
// N6: 「正解が単独最長」の割合をモードごとに40%未満に保つ（上の戦略得点とは別指標で、正解が唯一の最長である割合そのもの）。
export function uniqueLongestRates(qs = publishedQuestions): Record<string, number> {
  const byMode: Record<string, { n: number; hit: number }> = {};
  for (const q of singles(qs)) {
    const m = (byMode[q.mode] ??= { n: 0, hit: 0 });
    m.n++;
    const l = q.choices.map(len);
    const max = Math.max(...l);
    if (l[q.answer[0]] === max && l.filter((x) => x === max).length === 1) m.hit++;
  }
  return Object.fromEntries(Object.entries(byMode).map(([k, v]) => [k, v.hit / v.n]));
}
// N11: ヘッジ表現（〜を含む／など／場合がある等）が正解側に偏りすぎていないこと。
const HEDGE = /を含む|など|場合がある|ことがある|こともある|可能性が|一般的には|通常は|傾向が|ことが多い/;
export function hedgeRates(qs = publishedQuestions): { correct: number; wrong: number } {
  let c = 0; let w = 0; let nw = 0; const s = singles(qs);
  for (const q of s) q.choices.forEach((x, i) => { if (i === q.answer[0]) { if (HEDGE.test(x)) c++; } else { nw++; if (HEDGE.test(x)) w++; } });
  return { correct: c / s.length, wrong: w / nw };
}
// N11: 全選択肢が数値の問題で、正解が値の中央（最小でも最大でもない位置）に偏りすぎていないこと。
// 選択肢全体が数値形のものだけを対象にする（文章中の数値や「第3期」のような序数を拾っただけの問題は除外）。
const NUMERIC_CHOICE = /^約?-?\d[\d,]*(\.\d+)?(×-?\d[\d,]*(\.\d+)?|分の\d+)?(ビット|回|個|%|％)?$/;
export function numericMiddleRate(qs = publishedQuestions): { n: number; rate: number } {
  let n = 0; let mid = 0;
  for (const q of singles(qs)) {
    if (!q.choices.every((c) => NUMERIC_CHOICE.test(c.trim()))) continue;
    const vals = q.choices.map((c) => { const m = c.replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? parseFloat(m[0]) : NaN; });
    if (vals.some((v) => Number.isNaN(v)) || new Set(vals).size !== vals.length) continue;
    n++;
    const sorted = [...vals].sort((a, b) => a - b);
    const pos = sorted.indexOf(vals[q.answer[0]]);
    if (pos > 0 && pos < sorted.length - 1) mid++;
  }
  return { n, rate: n ? mid / n : 0 };
}
// N11: 問題文と語彙が重なる選択肢が正解に偏りすぎていないこと（本文の語を拾うだけで当たる状態にしない）。
function stemTokens(text: string): Set<string> {
  return new Set(text.match(/[一-龯々ァ-ヶー]{2,}|[A-Za-z][A-Za-z0-9]{2,}/g) ?? []);
}
export function keywordOverlapRate(qs = publishedQuestions): number {
  let eligible = 0; let hit = 0;
  for (const q of singles(qs)) {
    const st = stemTokens(q.stem);
    if (st.size < 3) continue;
    eligible++;
    const ov = q.choices.map((c) => { let k = 0; for (const t of stemTokens(c)) if (st.has(t)) k++; return k; });
    const maxD = Math.max(...ov.filter((_, i) => i !== q.answer[0]));
    if (ov[q.answer[0]] > maxD) hit++;
  }
  return eligible ? hit / eligible : 0;
}

describe('追加要件 N6／N11 の回帰ゲート（2026-12-10）', () => {
  it('N6: どのモードでも「正解が単独最長」の割合が4割未満', () => {
    const r = uniqueLongestRates();
    for (const [mode, rate] of Object.entries(r)) expect(rate, mode).toBeLessThan(0.4);
  });
  it('N11: ヘッジ表現（など・を含む・場合がある等）が正解側に偏りすぎていない', () => {
    const r = hedgeRates();
    expect(r.correct - r.wrong).toBeLessThan(0.12);
  });
  it('N11: 数値選択肢で正解が中央値に偏りすぎていない', () => {
    const r = numericMiddleRate();
    expect(r.n).toBeGreaterThan(20);
    expect(r.rate).toBeLessThan(0.75);
  });
  it('N11: 問題文とのキーワード重複が正解に偏りすぎていない', () => {
    expect(keywordOverlapRate()).toBeLessThan(0.25);
  });
});
