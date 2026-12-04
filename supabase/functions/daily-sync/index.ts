// Supabase Edge Function: daily-sync
//
// 1日1回 GitHub Actions から呼ばれ、2つの仕事をする。
//
//   1. 「いつもの人の新作」のキャッシュ更新
//      youtube_channels に登録済み(かつ有効)なチャンネルの新着動画を
//      youtube_videos に保存する。チャンネル一覧はNotionとは切り離されており、
//      画面から手動で管理する(ここでは増減させない)。
//      画面はこのテーブルだけを読むので、表示は即座かつAPIを消費しない。
//
//   2. Notionの「最後に食べた日」の書き戻し
//      献立は未来日でも登録できるため、実際に過ぎた日付の献立だけを対象に
//      Notionのレシピページへ最終調理日を書き戻す。
//      (Notion側は手入力のため136件中107件が空、という状態の解消)
//
// YouTube APIのクォータ消費は有効チャンネル数ぶん(1チャンネル1ユニット)。既定枠は10,000なので
// 実質無料。search.list(1日100回の別枠)は使っていない。
//
// 必要な secrets:
//   DAILY_SYNC_SECRET          GitHub Actions と共有する合言葉
//   YOUTUBE_API_KEY            YouTube Data API v3 のキー(アプリケーション制限なし)
//   NOTION_TOKEN               既存のものを流用
//   NOTION_DATABASE_ID         既存のものを流用(DB_レシピリスト)
//
// デプロイ時は --no-verify-jwt を付けること(Actionsはログインしないため)。

import { serve } from 'https://deno.land/std@0.192.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

const DAILY_SYNC_SECRET = Deno.env.get('DAILY_SYNC_SECRET')
const YOUTUBE_API_KEY = Deno.env.get('YOUTUBE_API_KEY')
const NOTION_TOKEN = Deno.env.get('NOTION_TOKEN')
const NOTION_DATABASE_ID = Deno.env.get('NOTION_DATABASE_ID')
const NOTION_VERSION = '2022-06-28'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

const LAST_EATEN_PROP_NAME = '最後に食べた日'

// 1チャンネルあたり何本の新着を保持するか
const VIDEOS_PER_CHANNEL = 5
// 何日前までの動画を「新作」とみなすか。
// この日数を過ぎた動画はキャッシュから削除する(DBを無制限に太らせないため)。
const NEW_WITHIN_DAYS = 30

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-daily-sync-secret',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

async function youtube(path: string, params: Record<string, string>) {
  const qs = new URLSearchParams({ ...params, key: YOUTUBE_API_KEY! })
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${qs}`)
  const data = await res.json()
  if (!res.ok) throw { status: res.status, body: data }
  return data
}

async function notion(path: string, init: RequestInit = {}) {
  const res = await fetch(`https://api.notion.com/v1/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${NOTION_TOKEN}`,
      'Notion-Version': NOTION_VERSION,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
  const data = await res.json()
  if (!res.ok) throw { status: res.status, body: data }
  return data
}

// --- 1. YouTube新着キャッシュの更新 ---
async function syncYoutube(supabase: any) {
  if (!YOUTUBE_API_KEY) return { skipped: 'YOUTUBE_API_KEY が未設定' }

  // チャンネル一覧はNotionから作らない。画面で管理されたものをそのまま使う。
  const { data: enabledRows, error } = await supabase
    .from('youtube_channels')
    .select('channel_id, uploads_playlist_id')
    .eq('enabled', true)
  if (error) throw error
  if (!enabledRows || enabledRows.length === 0) {
    return { channels: 0, videos: 0, note: '有効なチャンネルなし' }
  }

  const since = new Date(Date.now() - NEW_WITHIN_DAYS * 86400000)
  const videoRows: any[] = []
  let failed = 0
  for (const row of enabledRows) {
    if (!row.uploads_playlist_id) continue
    try {
      // playlistItems.list は1ユニット。search.list(1日100回の別枠)は使わない。
      const data = await youtube('playlistItems', {
        part: 'snippet',
        playlistId: row.uploads_playlist_id,
        maxResults: String(VIDEOS_PER_CHANNEL),
      })
      for (const item of data.items ?? []) {
        const s = item.snippet
        const vid = s?.resourceId?.videoId
        if (!vid || !s?.publishedAt) continue
        if (new Date(s.publishedAt) < since) continue
        videoRows.push({
          video_id: vid,
          channel_id: row.channel_id,
          title: s.title ?? '',
          // 概要欄。材料の取り出し元にする。レスポンスに最初から含まれるので
          // 保存してもAPIの消費は増えない。
          description: s.description ?? '',
          thumbnail_url: s.thumbnails?.medium?.url ?? s.thumbnails?.default?.url ?? null,
          published_at: s.publishedAt,
          fetched_at: new Date().toISOString(),
        })
      }
    } catch (e) {
      // 1チャンネル失敗しても残りは取る(チャンネル削除・非公開化などを想定)
      failed += 1
      console.error('playlistItems failed', row.channel_id, e)
    }
  }

  if (videoRows.length > 0) {
    await supabase.from('youtube_videos').upsert(videoRows, { onConflict: 'video_id' })
  }

  // 古くなった動画と、無効化されたチャンネルの動画は消す
  await supabase.from('youtube_videos').delete().lt('published_at', since.toISOString())
  const { data: offRows } = await supabase
    .from('youtube_channels')
    .select('channel_id')
    .eq('enabled', false)
  const offIds = (offRows ?? []).map((r: any) => r.channel_id)
  if (offIds.length > 0) {
    await supabase.from('youtube_videos').delete().in('channel_id', offIds)
  }

  // 既読記録は押すたびに増え続けるので、もう再表示されえないぶんを掃除する。
  // (保持期間を過ぎ、かつ動画キャッシュにも残っていないもの)
  const { data: pruned } = await supabase.rpc('prune_youtube_dismissed', {
    retain_days: NEW_WITHIN_DAYS,
  })

  return {
    channels: enabledRows.length,
    videos: videoRows.length,
    failed,
    prunedDismissed: pruned ?? 0,
  }
}

// --- 2. Notionの「最後に食べた日」書き戻し ---
async function syncLastEaten(supabase: any) {
  if (!NOTION_DATABASE_ID) return { skipped: 'NOTION_DATABASE_ID が未設定' }

  const today = new Date().toISOString().slice(0, 10)
  // 未来日の献立はまだ食べていないので対象外。過ぎた日付だけを見る。
  const { data: rows, error } = await supabase
    .from('meals')
    .select('notion_page_id, date')
    .not('notion_page_id', 'is', null)
    .lte('date', today)
  if (error) throw error

  // レシピごとの最新の調理日
  const latest = new Map<string, string>()
  for (const r of rows ?? []) {
    const cur = latest.get(r.notion_page_id)
    if (!cur || r.date > cur) latest.set(r.notion_page_id, r.date)
  }
  if (latest.size === 0) return { updated: 0 }

  // 現在値はページを1件ずつGETせず、DB全体を1回走査して集める。
  // 1件ずつだと初回に100回以上Notionを叩くことになり、レート制限(約3req/秒)に当たる。
  const currentById = new Map<string, string | null>()
  let cursor: string | undefined = undefined
  do {
    const data = await notion(`databases/${NOTION_DATABASE_ID}/query`, {
      method: 'POST',
      body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
    })
    for (const page of data.results ?? []) {
      currentById.set(page.id, page.properties?.[LAST_EATEN_PROP_NAME]?.date?.start ?? null)
    }
    cursor = data.has_more ? data.next_cursor : undefined
  } while (cursor)

  let updated = 0
  let skipped = 0
  let failed = 0
  for (const [pageId, date] of latest) {
    // 既に同じ日付以降が入っていれば書き換えない。
    // 初回は大量に更新が走るが、2回目以降はほぼ全件ここで止まる。
    const cur = currentById.get(pageId)
    if (cur && cur >= date) {
      skipped += 1
      continue
    }
    try {
      await notion(`pages/${pageId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          properties: { [LAST_EATEN_PROP_NAME]: { date: { start: date } } },
        }),
      })
      updated += 1
      // Notionのレート制限は平均3req/秒。余裕をもって間隔を空ける。
      await new Promise((r) => setTimeout(r, 350))
    } catch (e) {
      // 1件失敗しても全体は止めない(ページ削除済みなどを想定)。翌日の実行で再試行される。
      failed += 1
      console.error('last-eaten update failed', pageId, e)
    }
  }
  return { updated, skipped, failed }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  if (!DAILY_SYNC_SECRET) return json({ error: 'DAILY_SYNC_SECRET が未設定' }, 500)
  if (req.headers.get('x-daily-sync-secret') !== DAILY_SYNC_SECRET) {
    return json({ error: 'unauthorized' }, 401)
  }
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: 'Supabaseの環境変数が未設定' }, 500)
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const body = await req.json().catch(() => ({}))
  // 片方だけ動かしたいとき用(既定は両方)
  const tasks: string[] = Array.isArray(body.tasks) ? body.tasks : ['youtube', 'last-eaten']

  const result: Record<string, unknown> = {}
  for (const task of tasks) {
    try {
      if (task === 'youtube') result.youtube = await syncYoutube(supabase)
      if (task === 'last-eaten') result.lastEaten = await syncLastEaten(supabase)
    } catch (e: any) {
      // 片方が落ちても、もう片方の結果は返す
      result[task] = { error: e?.body ?? String(e) }
    }
  }

  return json({ ok: true, ...result })
})
