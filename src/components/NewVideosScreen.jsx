import { useEffect, useMemo, useState } from 'react'
import { DeleteIcon } from './ActionIcons.jsx'
import {
  fetchNewVideos,
  fetchChannels,
  setChannelEnabled,
  deleteChannel,
  addChannel,
  dismissVideo,
  dismissVideos,
} from '../utils/youtubeApi.js'
import { insertWishlistItem } from '../utils/wishlistApi.js'
import VideoRegisterSheet from './VideoRegisterSheet.jsx'

// 「新作」タブ。レシピに登録したYouTube URLから自動で割り出した
// 「いつも参考にしているチャンネル」の新着動画を出す。
//
// 表示はSupabaseのキャッシュを読むだけ。YouTube APIを叩くのは
// 1日1回のdaily-syncと、チャンネルを手動追加したときだけ。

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
  const [showHidden, setShowHidden] = useState(false)
  const [addInput, setAddInput] = useState('')
  const [adding, setAdding] = useState(false)
  const [note, setNote] = useState(null)
  const [registering, setRegistering] = useState(null) // 献立+買い物の登録対象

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

  const active = useMemo(() => channels.filter((c) => c.enabled), [channels])
  const hidden = useMemo(() => channels.filter((c) => !c.enabled), [channels])

  async function handleWishlist(v) {
    try {
      await insertWishlistItem({ name: v.title, notion_url: v.url, source: 'youtube' })
      setNote(`「${v.title}」を食べたいリストに追加しました`)
    } catch (e) {
      console.error(e)
      // 原因を握りつぶすと「動かない」としか分からなくなるので、理由をそのまま出す
      setNote(`追加に失敗しました: ${e?.message ?? e}`)
    }
  }

  // 表示中をまとめて既読にする。以後この一覧には差分だけが並ぶ。
  async function handleReadAll() {
    if (videos.length === 0) return
    if (!window.confirm(`表示中の${videos.length}件を既読にしますか？\n以後は新しく公開されたものだけが並びます。`))
      return
    const ids = videos.map((v) => v.video_id)
    setVideos([])
    try {
      await dismissVideos(ids)
      setNote(`${ids.length}件を既読にしました`)
    } catch (e) {
      console.error(e)
      setNote('既読にできませんでした')
      load()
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
    } catch (e) {
      console.error(e)
    } finally {
      load()
    }
  }

  async function handleDeleteChannel(c) {
    if (!window.confirm(`「${c.title}」を削除しますか？`)) return
    try {
      await deleteChannel(c.channel_id)
      setNote(`「${c.title}」を削除しました`)
    } catch (e) {
      console.error(e)
      setNote('削除に失敗しました')
    } finally {
      load()
    }
  }

  async function handleAdd() {
    const input = addInput.trim()
    if (!input || adding) return
    setAdding(true)
    try {
      const res = await addChannel(input)
      setAddInput('')
      setNote(
        res.channel.alreadyExisted
          ? `「${res.channel.title}」は登録済みです（新着を取り直しました）`
          : `「${res.channel.title}」を追加しました（新着${res.videos}件）`
      )
      load()
    } catch (e) {
      console.error(e)
      setNote(e.message || '追加に失敗しました')
    } finally {
      setAdding(false)
    }
  }

  if (videos === undefined) return <p className="loading-text">読み込み中…</p>

  return (
    <div className="videos-view">
      <div className="results-area-head discover-head">
        <p className="area-label">{videos.length > 0 ? `新着 ${videos.length}件` : '新着なし'}</p>
        <div className="videos-head-actions">
          {videos.length > 0 && (
            <button type="button" className="view-toggle-btn" onClick={handleReadAll}>
              すべて既読
            </button>
          )}
          <button
            type="button"
            className={showChannels ? 'view-toggle-btn active' : 'view-toggle-btn'}
            onClick={() => setShowChannels((s) => !s)}
          >
            チャンネル{active.length > 0 ? `(${active.length})` : ''}
          </button>
        </div>
      </div>

      {note && (
        <button type="button" className="discover-note" onClick={() => setNote(null)}>
          {note}
        </button>
      )}

      {showChannels && (
        <div className="channel-panel">
          {active.length === 0 && hidden.length === 0 ? (
            <p className="m3-supporting-text">
              まだチャンネルがありません。下の欄にYouTubeのチャンネルURLや動画URLを貼って追加してください。
            </p>
          ) : (
            active.map((c) => (
              <div className="channel-row" key={c.channel_id}>
                <label className="channel-label">
                  <input type="checkbox" checked onChange={() => toggleChannel(c)} />
                  <span className="channel-name">{c.title}</span>
                </label>
                <button
                  type="button"
                  className="icon-btn icon-btn-danger icon-btn-sm"
                  onClick={() => handleDeleteChannel(c)}
                  aria-label="削除"
                >
                  <DeleteIcon />
                </button>
              </div>
            ))
          )}

          {hidden.length > 0 && (
            <>
              <button
                type="button"
                className="channel-hidden-toggle"
                onClick={() => setShowHidden((s) => !s)}
              >
                {showHidden ? '▾' : '▸'} 非表示のチャンネル（{hidden.length}）
              </button>
              {showHidden &&
                hidden.map((c) => (
                  <div className="channel-row channel-row-off" key={c.channel_id}>
                    <label className="channel-label">
                      <input type="checkbox" checked={false} onChange={() => toggleChannel(c)} />
                      <span className="channel-name">{c.title}</span>
                    </label>
                    <button
                      type="button"
                      className="icon-btn icon-btn-danger icon-btn-sm"
                      onClick={() => handleDeleteChannel(c)}
                      aria-label="削除"
                    >
                      <DeleteIcon />
                    </button>
                  </div>
                ))}
            </>
          )}

          <div className="channel-add">
            <input
              className="m3-text-field"
              type="text"
              value={addInput}
              placeholder="YouTubeのチャンネルURL / @ハンドル / 動画URL"
              onChange={(e) => setAddInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAdd()
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={adding || !addInput.trim()}
              onClick={handleAdd}
            >
              {adding ? '追加中…' : '追加'}
            </button>
          </div>
          <p className="m3-supporting-text">
            チェックを外すと新着を取りにいかなくなります(あとで戻せます)。
            ゴミ箱は一覧から完全に削除します。Notionのレシピとは連動しません。
          </p>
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
              <button type="button" className="btn btn-primary" onClick={() => setRegistering(v)}>
                献立と買い物に登録
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => handleWishlist(v)}>
                食べたいへ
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

      {registering && (
        <VideoRegisterSheet
          video={registering}
          onClose={() => setRegistering(null)}
          onDone={(msg) => {
            setRegistering(null)
            setNote(msg)
          }}
        />
      )}
    </div>
  )
}
