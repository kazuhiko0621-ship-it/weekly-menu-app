// Supabase Edge Function: daily-sync
//
// 1日1回 GitHub Actions から呼ばれ、2つの仕事をする。
//
//   1. 「いつもの人の新作」のキャッシュ更新
//      レシピに登録されたYouTube URLからチャンネルを自動抽出し、
//      各チャンネルの新着動画を youtube_videos に保存する。
//      画面はこのテーブルだけを読むので、表示は即座かつAPIを消費しない。
//
//   2. Notionの「最後に食べた日」の書き戻し
//      献立は未来日でも登録できるため、実際に過ぎた日付の献立だけを対象に
//      Notionのレシピページへ最終調理日を書き戻す。
//      (Notion側は手入力のため136件中107件が空、という状態の解消)
//
// YouTube APIのクォータ消費は1日あたり15ユニット前後。既定枠は10,000なので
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

const URL_PROP_NAME = 'URL'
const LAST_EATEN_PROP_NAME = '最後に食べた日'

// 1チャンネルあたり何本の新着を保持するか
const VIDEOS_PER_CHANNEL = 5
// 何日前までの動画を「新作」とみなすか
const NEW_WITHIN_DAYS = 60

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

// https://www.youtube.com/watch?v=XXXX / https://youtu.be/XXXX の両方から動画IDを取る
function extractVideoId(url: string): string | null {
  if (!url) return null
  try {
    const u = new URL(url)
    if (u.hostname.includes('youtu.be')) {
      const id = u.pathname.replace(/^\//, '').split('/')[0]
      return id || null
    }
    if (u.hostname.includes('youtube.com')) {
      const v = u.searchParams.get('v')
      if (v) return v
      // /shorts/XXXX や /embed/XXXX の形式
      const m = u.pathname.match(/\/(shorts|embed|v)\/([^/?]+)/)
      if (m) return m[2]
    }
  } catch {
    return null
  }
  return null
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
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

// レシピDBを全件走査して、URLプロパティに入っているYouTube動画IDを集める
async function collectRecipeVideoIds(): Promise<string[]> {
  const ids: string[] = []
  let cursor: string | undefined = undefined
  do {
    const data = await notion(`databases/${NOTION_DATABASE_ID}/query`, {
      method: 'POST',
      body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
    })
    for (const page of data.results ?? []) {
      const prop = page.properties?.[URL_PROP_NAME]
      const url = prop?.type === 'url' ? prop.url : null
      const id = url ? extractVideoId(url) : null
      if (id) ids.push(id)
    }
    cursor = data.has_more ? data.next_cursor : undefined
  } while (cursor)
  return ids
}

// --- 1. YouTube新着キャッシュの更新 ---
async function syncYoutube(supabase: any) {
  if (!YOUTUBE_API_KEY) return { skipped: 'YOUTUBE_API_KEY が未設定' }

  const videoIds = await collectRecipeVideoIds()
  if (videoIds.length === 0) return { channels: 0, videos: 0, note: 'YouTube由来のレシピなし' }

  // 動画IDからチャンネルを逆引きする。videos.list は50件まとめて1ユニット。
  const channelCount = new Map<string, { title: string; count: number }>()
  for (const group of chunk(Array.from(new Set(videoIds)), 50)) {
    const data = await youtube('videos', { part: 'snippet', id: group.join(',') })
    for (const item of data.items ?? []) {
      const cid = item.snippet?.channelId
      if (!cid) continue
      const cur = channelCount.get(cid)
      if (cur) cur.count += 1
      else channelCount.set(cid, { title: item.snippet.channelTitle ?? '(不明)', count: 1 })
    }
  }
  if (channelCount.size === 0) return { channels: 0, videos: 0 }

  // 各チャンネルのアップロード用プレイリストIDを取る(50件まとめて1ユニット)
  const uploads = new Map<string, string>()
  for (const group of chunk(Array.from(channelCount.keys()), 50)) {
    const data = await youtube('channels', { part: 'contentDetails', id: group.join(',') })
    for (const item of data.items ?? []) {
      const pid = item.contentDetails?.relatedPlaylists?.uploads
      if (pid) uploads.set(item.id, pid)
    }
  }

  // チャンネルを登録。enabled は既存値を保つため、ここでは更新対象に含めない。
  const channelRows = Array.from(channelCount.entries()).map(([channel_id, v]) => ({
    channel_id,
    title: v.title,
    uploads_playlist_id: uploads.get(channel_id) ?? null,
    recipe_count: v.count,
    updated_at: new Date().toISOString(),
  }))
  await supabase.from('youtube_channels').upsert(channelRows, { onConflict: 'channel_id' })

  // 無効化されていないチャンネルだけ新着を取りにいく
  const { data: enabledRows } = await supabase
    .from('youtube_channels')
    .select('channel_id, uploads_playlist_id')
    .eq('enabled', true)

  const since = new Date(Date.now() - NEW_WITHIN_DAYS * 86400000)
  const videoRows: any[] = []
  for (const row of enabledRows ?? []) {
    if (!row.uploads_playlist_id) continue
    // playlistItems.list は1ユニット。search.list(1日100回の別枠)を避けるため、こちらを使う。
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
        thumbnail_url:
          s.thumbnails?.medium?.url ?? s.thumbnails?.default?.url ?? null,
        published_at: s.publishedAt,
        fetched_at: new Date().toISOString(),
      })
    }
  }

  if (videoRows.length > 0) {
    await supabase.from('youtube_videos').upsert(videoRows, { onConflict: 'video_id' })
  }

  // 古くなった動画は消す(テーブルを無限に太らせない)
  await supabase.from('youtube_videos').delete().lt('published_at', since.toISOString())

  return { channels: channelRows.length, videos: videoRows.length }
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
