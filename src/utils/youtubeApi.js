import { supabase } from '../supabaseClient.js'

// 「いつもの人の新作」。画面はSupabaseのキャッシュだけを読む。
// YouTube APIを叩くのは1日1回のdaily-syncと、チャンネル手動追加のときだけ。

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

// チャンネル単位で新着を出す/出さないを切り替える。
// オフにしたときはキャッシュ済みの動画も消して、一覧をきれいに保つ。
export async function setChannelEnabled(channelId, enabled) {
  const { error } = await supabase
    .from('youtube_channels')
    .update({ enabled })
    .eq('channel_id', channelId)
  if (error) throw error
  if (!enabled) {
    await supabase.from('youtube_videos').delete().eq('channel_id', channelId)
  }
}

// 手動追加したチャンネルだけ完全に削除できる。
// レシピ由来のものは翌日の同期で復活するため、削除ではなくオフで隠す。
export async function deleteChannel(channelId) {
  const { error } = await supabase
    .from('youtube_channels')
    .delete()
    .eq('channel_id', channelId)
    .eq('source', 'manual')
  if (error) throw error
}

// チャンネルURL / @ハンドル / 動画URL のいずれかから登録する
export async function addChannel(input) {
  const { data, error } = await supabase.functions.invoke('youtube-add-channel', {
    body: { input },
  })
  if (error) throw error
  if (data?.error) {
    throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error))
  }
  return data
}

// 「興味なし」。次回以降この動画は出さない。
export async function dismissVideo(videoId) {
  const { error } = await supabase.from('youtube_dismissed').upsert({ video_id: videoId })
  if (error) throw error
}
