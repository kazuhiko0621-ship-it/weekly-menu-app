// Supabase Edge Function: youtube-add-channel
//
// 「新作」タブからチャンネルを手動追加するための入口。
// レシピのURLに由来しないチャンネル(まだ一度も作っていない料理人など)を
// 自分で登録できるようにする。
//
// 入力はYouTubeのURLなら何でもよい。次のいずれかを受け付ける:
//   https://www.youtube.com/@handle
//   https://www.youtube.com/channel/UCxxxxxxxx
//   https://www.youtube.com/watch?v=xxxxxxxx  (その動画のチャンネルを登録)
//   @handle / UCxxxxxxxx  (URLでなく単体でも可)
//
// クォータ消費は1回あたり2〜3ユニット。既定枠10,000に対して誤差。
// search.list(1日100回の別枠)は使わない。
//
// 必要な secrets: YOUTUBE_API_KEY(daily-syncと共用)

import { serve } from 'https://deno.land/std@0.192.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

const YOUTUBE_API_KEY = Deno.env.get('YOUTUBE_API_KEY')
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

const VIDEOS_PER_CHANNEL = 5
const NEW_WITHIN_DAYS = 60

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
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

// 入力文字列から「何で引くか」を決める
function parseInput(raw: string): { kind: 'id' | 'handle' | 'video'; value: string } | null {
  const s = (raw ?? '').trim()
  if (!s) return null

  // URLでない単体表記
  if (/^UC[\w-]{20,}$/.test(s)) return { kind: 'id', value: s }
  if (/^@[\w.\-]+$/.test(s)) return { kind: 'handle', value: s }

  let u: URL
  try {
    u = new URL(s.startsWith('http') ? s : `https://${s}`)
  } catch {
    return null
  }
  if (!u.hostname.includes('youtube.com') && !u.hostname.includes('youtu.be')) return null

  if (u.hostname.includes('youtu.be')) {
    const id = u.pathname.replace(/^\//, '').split('/')[0]
    return id ? { kind: 'video', value: id } : null
  }
  const v = u.searchParams.get('v')
  if (v) return { kind: 'video', value: v }

  const mChannel = u.pathname.match(/\/channel\/(UC[\w-]+)/)
  if (mChannel) return { kind: 'id', value: mChannel[1] }

  const mHandle = u.pathname.match(/\/(@[\w.\-]+)/)
  if (mHandle) return { kind: 'handle', value: mHandle[1] }

  const mShort = u.pathname.match(/\/(shorts|embed|v)\/([^/?]+)/)
  if (mShort) return { kind: 'video', value: mShort[2] }

  return null
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (!YOUTUBE_API_KEY) return json({ error: 'YOUTUBE_API_KEY が設定されていません' }, 500)
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: 'Supabaseの環境変数が未設定' }, 500)
  }

  try {
    const body = await req.json().catch(() => ({}))
    const parsed = parseInput(body.input ?? '')
    if (!parsed) {
      return json(
        { error: 'YouTubeのチャンネルURL、@ハンドル、または動画URLを入力してください' },
        400
      )
    }

    // 動画URLで指定された場合は、まずその動画のチャンネルを割り出す
    let channelId: string | null = null
    let handle: string | null = null
    if (parsed.kind === 'video') {
      const data = await youtube('videos', { part: 'snippet', id: parsed.value })
      channelId = data.items?.[0]?.snippet?.channelId ?? null
      if (!channelId) return json({ error: '動画が見つかりませんでした' }, 404)
    } else if (parsed.kind === 'id') {
      channelId = parsed.value
    } else {
      handle = parsed.value
    }

    const data = await youtube('channels', {
      part: 'snippet,contentDetails',
      ...(channelId ? { id: channelId } : { forHandle: handle! }),
    })
    const item = data.items?.[0]
    if (!item) return json({ error: 'チャンネルが見つかりませんでした' }, 404)

    const id: string = item.id
    const title: string = item.snippet?.title ?? '(不明)'
    const uploads: string | null = item.contentDetails?.relatedPlaylists?.uploads ?? null

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

    // 既にレシピ由来で登録済みなら source は上書きしない(日次同期の管理下に残す)
    const { data: existing } = await supabase
      .from('youtube_channels')
      .select('channel_id, source')
      .eq('channel_id', id)
      .maybeSingle()

    await supabase.from('youtube_channels').upsert(
      {
        channel_id: id,
        title,
        uploads_playlist_id: uploads,
        enabled: true,
        updated_at: new Date().toISOString(),
        ...(existing ? {} : { source: 'manual', recipe_count: 0 }),
      },
      { onConflict: 'channel_id' }
    )

    // 追加した直後に新着が見えるよう、その場で取得する(翌日の同期を待たない)
    let videoCount = 0
    if (uploads) {
      const since = new Date(Date.now() - NEW_WITHIN_DAYS * 86400000)
      const pl = await youtube('playlistItems', {
        part: 'snippet',
        playlistId: uploads,
        maxResults: String(VIDEOS_PER_CHANNEL),
      })
      const rows = (pl.items ?? [])
        .map((it: any) => it.snippet)
        .filter((s: any) => s?.resourceId?.videoId && s?.publishedAt)
        .filter((s: any) => new Date(s.publishedAt) >= since)
        .map((s: any) => ({
          video_id: s.resourceId.videoId,
          channel_id: id,
          title: s.title ?? '',
          thumbnail_url: s.thumbnails?.medium?.url ?? s.thumbnails?.default?.url ?? null,
          published_at: s.publishedAt,
          fetched_at: new Date().toISOString(),
        }))
      if (rows.length > 0) {
        await supabase.from('youtube_videos').upsert(rows, { onConflict: 'video_id' })
        videoCount = rows.length
      }
    }

    return json({
      channel: { channel_id: id, title, alreadyExisted: !!existing },
      videos: videoCount,
    })
  } catch (e: any) {
    const status = e?.status ?? 500
    return json({ error: e?.body ?? String(e) }, status)
  }
})
