import { supabase } from '../supabaseClient.js'

// 「いつもの人の新作」。画面はSupabaseのキャッシュだけを読む。
// YouTube APIを叩くのは1日1回のdaily-syncだけなので、表示は即座で
// クォータも消費しない。

export async function fetchNewVideos() {
  const [{ data: videos, error: ve }, { data: channels }, { data: dismissed }] =
    await Promise.all([
      supabase.from('youtube_videos').select('*').order('published_at', { ascending: false }),
      supabase.from('youtube_channels').select('channel_id, title, recipe_count, enabled'),
      supabase.from('youtube_dismissed').select('video_id'),
    ])
  if (ve) throw ve

  const chMap = new Map((channels ?? []).map((c) => [c.channel_id, c]))
  const hidden = new Set((dismissed ?? []).map((d) => d.video_id))

  return (videos ?? [])
    .filter((v) => !hidden.has(v.video_id))
    .filter((v) => chMap.get(v.channel_id)?.enabled !== false)
    .map((v) => ({
      ...v,
      channelTitle: chMap.get(v.channel_id)?.title ?? '',
      recipeCount: chMap.get(v.channel_id)?.recipe_count ?? 0,
      url: `https://www.youtube.com/watch?v=${v.video_id}`,
    }))
}

export async function fetchChannels() {
  const { data, error } = await supabase
    .from('youtube_channels')
    .select('*')
    .order('recipe_count', { ascending: false })
  if (error) throw error
  return data ?? []
}

// チャンネル単位で新着を出す/出さないを切り替える
export async function setChannelEnabled(channelId, enabled) {
  const { error } = await supabase
    .from('youtube_channels')
    .update({ enabled })
    .eq('channel_id', channelId)
  if (error) throw error
}

// 「興味なし」。次回以降この動画は出さない。
export async function dismissVideo(videoId) {
  const { error } = await supabase.from('youtube_dismissed').upsert({ video_id: videoId })
  if (error) throw error
}
