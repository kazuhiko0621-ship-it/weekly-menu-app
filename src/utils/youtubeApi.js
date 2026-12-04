import { supabase } from '../supabaseClient.js'

// 「いつもの人の新作」。画面はSupabaseのキャッシュだけを読む。
// YouTube APIを叩くのは1日1回のdaily-syncと、チャンネル手動追加のときだけ。

export async function fetchNewVideos() {
  const [{ data: videos, error: ve }, { data: channels }, { data: dismissed }] =
    await Promise.all([
      supabase
        .from('youtube_videos')
        .select('video_id, channel_id, title, thumbnail_url, published_at')
        .order('published_at', { ascending: false }),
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

// チャンネル一覧はNotionとは切り離された手動管理。探しやすいよう名前順。
// 概要欄は長いので一覧では読まず、登録するときに1件だけ取りにいく。
// (一覧で全件ぶん送ると外出時の通信量が増えるため)
export async function fetchVideoDescription(videoId) {
  const { data, error } = await supabase
    .from('youtube_videos')
    .select('description')
    .eq('video_id', videoId)
    .maybeSingle()
  if (error) throw error
  return data?.description ?? ''
}

export async function fetchChannels() {
  const { data, error } = await supabase.from('youtube_channels').select('*')
  if (error) throw error
  return (data ?? []).sort((a, b) => a.title.localeCompare(b.title, 'ja'))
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

// チャンネルを完全に削除する(動画キャッシュもカスケードで消える)。
// Notionとは切り離されているので、日次同期で復活することはない。
export async function deleteChannel(channelId) {
  const { error } = await supabase.from('youtube_channels').delete().eq('channel_id', channelId)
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

// いま表示されているぶんをまとめて既読にする。
// 同期は毎回「各チャンネルの最新5本・直近60日」を取り直すため、
// これを押さないと一度見た動画も残り続ける。押せば以後は差分だけが並ぶ。
export async function dismissVideos(videoIds) {
  if (!videoIds || videoIds.length === 0) return
  const { error } = await supabase
    .from('youtube_dismissed')
    .upsert(videoIds.map((video_id) => ({ video_id })))
  if (error) throw error
}
