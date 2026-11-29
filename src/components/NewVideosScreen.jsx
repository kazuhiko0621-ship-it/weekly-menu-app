import { useEffect, useState } from 'react'
import { DeleteIcon } from './ActionIcons.jsx'
import { fetchNewVideos, fetchChannels, setChannelEnabled, dismissVideo } from '../utils/youtubeApi.js'
import { insertWishlistItem } from '../utils/wishlistApi.js'

// 「新作」タブ。レシピに登録したYouTube URLから自動で割り出した
// 「いつも参考にしているチャンネル」の新着動画を出す。
//
// 表示はSupabaseのキャッシュを読むだけ。YouTube APIを叩くのは
// 1日1回のdaily-syncのみなので、ここを何度開いてもクォータは減らない。

function formatDate(iso) {
  const d = new Date(iso)
  const days = Math.floor((Date.now() - d.getTime()) / 86400000)
  if (days <= 0) return '今日'
  if (days === 1) return '昨日'
  if (days < 7) return `${days}日前`
  return `${d.getMonth() + 1}/${d.getDate()}`
}

export default function NewVideosScreen() {
  const [videos, setVideos] = useState(undefined)
  const [channels, setChannels] = useState([])
  const [showChannels, setShowChannels] = useState(false)
  const [note, setNote] = useState(null)

  function load() {
    Promise.all([fetchNewVideos(), fetchChannels()])
      .then(([v, c]) => {
        setVideos(v)
        setChannels(c)
      })
      .catch((e) => {
        console.error(e)
        setVideos([])
      })
  }

  useEffect(load, [])

  async function handleWishlist(v) {
    try {
      await insertWishlistItem({ name: v.title, notion_url: v.url, source: 'youtube' })
      setNote(`「${v.title}」を食べたいリストに追加しました`)
    } catch (e) {
      console.error(e)
      setNote('追加に失敗しました')
    }
  }

  async function handleDismiss(v) {
    setVideos((prev) => prev.filter((x) => x.video_id !== v.video_id))
    try {
      await dismissVideo(v.video_id)
    } catch (e) {
      console.error(e)
      load()
    }
  }

  async function toggleChannel(c) {
    const next = !c.enabled
    setChannels((prev) =>
      prev.map((x) => (x.channel_id === c.channel_id ? { ...x, enabled: next } : x))
    )
    try {
      await setChannelEnabled(c.channel_id, next)
      load()
    } catch (e) {
      console.error(e)
      load()
    }
  }

  if (videos === undefined) return <p className="loading-text">読み込み中…</p>

  return (
    <div className="videos-view">
      <div className="results-area-head discover-head">
        <p className="area-label">
          {videos.length > 0 ? `新着 ${videos.length}件` : '新着なし'}
        </p>
        <button
          type="button"
          className="view-toggle-btn"
          onClick={() => setShowChannels((s) => !s)}
        >
          チャンネル{channels.length > 0 ? `(${channels.length})` : ''}
        </button>
      </div>

      {note && (
        <button type="button" className="discover-note" onClick={() => setNote(null)}>
          {note}
        </button>
      )}

      {showChannels && (
        <div className="channel-panel">
          {channels.length === 0 ? (
            <p className="m3-supporting-text">
              まだチャンネルが登録されていません。Notionのレシピに YouTube の URL が入っていると、
              翌日の同期で自動的に追加されます。
            </p>
          ) : (
            channels.map((c) => (
              <label className="channel-row" key={c.channel_id}>
                <input
                  type="checkbox"
                  checked={c.enabled}
                  onChange={() => toggleChannel(c)}
                />
                <span className="channel-name">{c.title}</span>
                <span className="channel-count">レシピ{c.recipe_count}件</span>
              </label>
            ))
          )}
        </div>
      )}

      {videos.length === 0 && (
        <p className="m3-empty">
          新着はまだありません。
          <br />
          毎朝1回、登録チャンネルの新作を取りにいきます。
        </p>
      )}

      <div className="video-list">
        {videos.map((v) => (
          <div className="video-row" key={v.video_id}>
            <a className="video-tap" href={v.url} target="_blank" rel="noreferrer">
              {v.thumbnail_url && (
                <img
                  className="video-thumb"
                  src={v.thumbnail_url}
                  alt=""
                  loading="lazy"
                  decoding="async"
                />
              )}
              <span className="video-body">
                <span className="video-title">{v.title}</span>
                <span className="video-meta">
                  {v.channelTitle}・{formatDate(v.published_at)}
                </span>
              </span>
            </a>
            <div className="video-actions">
              <button type="button" className="btn btn-ghost" onClick={() => handleWishlist(v)}>
                食べたいリストへ
              </button>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                onClick={() => handleDismiss(v)}
                aria-label="興味なし"
                title="興味なし"
              >
                <DeleteIcon />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
