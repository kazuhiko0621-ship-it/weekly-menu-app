import { supabase } from '../supabaseClient.js'
import { fetchAllMeals } from './mealsApi.js'

// 「発掘」= 登録済みなのに作っていないレシピを見つける。
//
// 判定にNotionの「最後に食べた日」は使わない。手入力のため大半が空で、
// 実態と合っていないため。実際の調理履歴(Supabaseのmeals)を正とする。
// なおmealsの履歴はアプリ導入以降しかないので、「履歴にない」=「作ったことがない」
// ではない。そこは評価プロパティ(0(未作成)かどうか)で補う。

// 直近これだけの日数に作ったものは出さない(まだ記憶に新しいため)
const RECENT_EXCLUDE_DAYS = 30
// 「ごぶさた」とみなす日数
const STALE_DAYS = 90
// 履歴が1件もないレシピを、何日ぶり相当として扱うか
const NO_HISTORY_DAYS = 400

const UNMADE_RATING = '0 (未作成)'

export function daysBetween(a, b) {
  return Math.floor((a.getTime() - b.getTime()) / 86400000)
}

// 「5 ★★★★★」→ 5
function ratingValue(rating) {
  const m = (rating ?? '').match(/^(\d)/)
  return m ? Number(m[1]) : null
}

// 今の月から季節を決める(Notionの季節プロパティと突き合わせる)
export function currentSeason(now = new Date()) {
  const m = now.getMonth() + 1
  if (m >= 3 && m <= 5) return '春'
  if (m >= 6 && m <= 8) return '夏'
  if (m >= 9 && m <= 11) return '秋'
  return '冬'
}

// Notionから全レシピを取得する(発掘用。評価・季節つき)
export async function fetchAllRecipes({ withCover = false } = {}) {
  const { data, error } = await supabase.functions.invoke('notion-search', {
    body: { mode: 'discover', withCover },
  })
  if (error) throw error
  if (data?.error) throw new Error(JSON.stringify(data.error))
  return data?.results ?? []
}

/**
 * レシピ一覧と調理履歴から、発掘候補をスコア順に組み立てる。
 * 理由チップ(reasons)を必ず付けて、なぜ出てきたかが画面で分かるようにする。
 */
export function buildDiscoverList(recipes, allMeals, now = new Date()) {
  // レシピごとの「最後に作った日」と「回数」を履歴から集計する
  const stats = new Map()
  for (const m of allMeals) {
    if (!m.notion_page_id) continue
    const cur = stats.get(m.notion_page_id)
    if (cur) {
      cur.count += 1
      if (m.date > cur.last) cur.last = m.date
    } else {
      stats.set(m.notion_page_id, { count: 1, last: m.date })
    }
  }

  const season = currentSeason(now)
  const todayKey = now.toISOString().slice(0, 10)
  const out = []

  for (const r of recipes) {
    const st = stats.get(r.id)
    // 未来日の献立はまだ食べていないので「最後に作った日」に含めない
    const last = st && st.last <= todayKey ? st.last : null
    const since = last ? daysBetween(now, new Date(`${last}T00:00:00`)) : null

    // 最近作ったものは発掘する必要がない
    if (since !== null && since < RECENT_EXCLUDE_DAYS) continue

    const rv = ratingValue(r.rating)
    const neverMade = r.rating === UNMADE_RATING
    const reasons = []
    let score = 0

    if (neverMade) {
      // 登録したまま一度も作っていない。いちばん掘り起こす価値がある。
      score += 55
      reasons.push({ key: 'new', label: '未挑戦' })
    } else if (last === null) {
      // 評価は付いている=作ったことはあるが、アプリの履歴には残っていない
      score += 38
      reasons.push({ key: 'stale', label: 'しばらく作っていない' })
    } else if (since >= STALE_DAYS) {
      const months = Math.floor(since / 30)
      score += Math.min(since, NO_HISTORY_DAYS) / NO_HISTORY_DAYS * 40
      reasons.push({ key: 'stale', label: months >= 12 ? '1年以上ぶり' : `${months}ヶ月ぶり` })
    } else {
      // 30〜90日。優先度は低いが候補には残す
      score += 8
    }

    if (rv === 5) {
      score += 30
      reasons.push({ key: 'rating', label: '★5' })
    } else if (rv === 4) {
      score += 18
      reasons.push({ key: 'rating', label: '★4' })
    }

    if ((r.seasons ?? []).includes(season)) {
      score += 20
      reasons.push({ key: 'season', label: `今が旬(${season})` })
    }

    out.push({
      ...r,
      lastCookedOn: last,
      daysSince: since,
      cookCount: st?.count ?? 0,
      reasons,
      score,
    })
  }

  out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'ja'))
  return out
}
