import { useEffect, useState } from 'react'
import NotionIcon from './NotionIcon.jsx'
import { SLOTS, toDateKey } from '../utils/date.js'
import { loadViewMode, saveViewMode } from '../utils/viewMode.js'
import { fetchAllRecipes, buildDiscoverList } from '../utils/discoverApi.js'
import { fetchAllMeals, insertMeal } from '../utils/mealsApi.js'
import { insertWishlistItem } from '../utils/wishlistApi.js'

// 「発掘」タブ。登録済みなのに作っていないレシピを掘り起こす。
// 未挑戦とごぶさたを別タブに分けず、1つのリストに理由チップ付きで混在させる。
// こうすることで毎回同じ顔ぶれにならず、なぜ出てきたかも一目で分かる。
const SHOW_LIMIT = 30

export default function DiscoverScreen({ onAdded }) {
  const [items, setItems] = useState(undefined)
  const [viewMode, setViewMode] = useState(loadViewMode)
  const [openId, setOpenId] = useState(null)
  const [selectedDateKey, setSelectedDateKey] = useState(() => toDateKey(new Date()))
  const [selectedSlot, setSelectedSlot] = useState('dinner')
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let cancelled = false
    setItems(undefined)
    setError(null)
    Promise.all([fetchAllRecipes({ withCover: viewMode === 'card' }), fetchAllMeals()])
      .then(([recipes, meals]) => {
        if (cancelled) return
        setItems(buildDiscoverList(recipes, meals))
      })
      .catch((e) => {
        if (cancelled) return
        console.error(e)
        setItems([])
        setError('レシピを取得できませんでした。Notionの接続設定を確認してください。')
      })
    return () => {
      cancelled = true
    }
  }, [viewMode])

  function changeView(v) {
    setViewMode(v)
    saveViewMode(v)
  }

  function openPicker(item) {
    setOpenId(item.id)
    setSelectedDateKey(toDateKey(new Date()))
    setSelectedSlot('dinner')
  }

  async function confirmAdd(item) {
    setSaving(true)
    try {
      await insertMeal({
        date: selectedDateKey,
        slot: selectedSlot,
        name: item.name,
        notion_page_id: item.id,
        notion_url: item.url,
        source: 'notion',
      })
      setOpenId(null)
      setNote(`「${item.name}」を献立に追加しました`)
      onAdded?.()
    } catch (e) {
      console.error(e)
      setNote(`追加に失敗しました: ${e?.message ?? e}`)
    } finally {
      setSaving(false)
    }
  }

  async function addToWishlist(item) {
    try {
      await insertWishlistItem({
        name: item.name,
        notion_page_id: item.id,
        notion_url: item.url,
        source: 'notion',
      })
      setNote(`「${item.name}」を食べたいリストに追加しました`)
    } catch (e) {
      console.error(e)
      setNote(`追加に失敗しました: ${e?.message ?? e}`)
    }
  }

  if (items === undefined) return <p className="loading-text">読み込み中…</p>

  const visible = items.slice(0, SHOW_LIMIT)
  const showCards = viewMode === 'card'

  return (
    <div className="discover-view">
      <div className="results-area-head discover-head">
        <p className="area-label">
          {items.length > 0 ? `しばらく作っていない ${items.length}件` : '候補なし'}
        </p>
        <div className="view-toggle" role="group" aria-label="表示">
          <button
            type="button"
            className={viewMode === 'list' ? 'view-toggle-btn active' : 'view-toggle-btn'}
            onClick={() => changeView('list')}
          >
            リスト
          </button>
          <button
            type="button"
            className={viewMode === 'card' ? 'view-toggle-btn active' : 'view-toggle-btn'}
            onClick={() => changeView('card')}
          >
            写真
          </button>
        </div>
      </div>

      {error && <div className="m3-banner m3-banner-error">{error}</div>}
      {note && (
        <button type="button" className="discover-note" onClick={() => setNote(null)}>
          {note}
        </button>
      )}

      {items.length === 0 && !error && (
        <p className="m3-empty">
          最近ひと通り作れているようです。
          <br />
          しばらく経つとここに候補が出てきます。
        </p>
      )}

      <div className={showCards ? 'discover-grid' : 'discover-list'}>
        {visible.map((item) => (
          <div className={showCards ? 'discover-card' : 'discover-row'} key={item.id}>
            <button
              type="button"
              className="discover-tap"
              onClick={() => (openId === item.id ? setOpenId(null) : openPicker(item))}
            >
              {showCards && (
                <span className="result-card-thumb">
                  {item.cover ? (
                    <img
                      src={item.cover}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="result-card-img"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none'
                      }}
                    />
                  ) : (
                    <span className="result-card-noimg">{item.emoji ?? '🍽'}</span>
                  )}
                </span>
              )}
              <span className="discover-body">
                <span className="discover-name">
                  {!showCards && <span className="meal-icon"><NotionIcon /></span>}
                  {item.name}
                </span>
                <span className="discover-reasons">
                  {item.reasons.map((r) => (
                    <span key={r.key} className={`reason-chip reason-${r.key}`}>
                      {r.label}
                    </span>
                  ))}
                </span>
              </span>
            </button>

            {openId === item.id && (
              <div className="popular-add-picker">
                <input
                  type="date"
                  className="date-input"
                  value={selectedDateKey}
                  onChange={(e) => setSelectedDateKey(e.target.value)}
                />
                <div className="picker-row">
                  {SLOTS.map((s) => (
                    <button
                      type="button"
                      key={s.key}
                      className={selectedSlot === s.key ? 'chip active' : 'chip'}
                      onClick={() => setSelectedSlot(s.key)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <div className="picker-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={saving}
                    onClick={() => confirmAdd(item)}
                  >
                    この日に追加
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => addToWishlist(item)}>
                    食べたいリストへ
                  </button>
                  <a className="btn btn-ghost" href={item.url} target="_blank" rel="noreferrer">
                    レシピを開く
                  </a>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {items.length > SHOW_LIMIT && (
        <p className="m3-supporting-text discover-more">
          ほか{items.length - SHOW_LIMIT}件。作るとこのリストから外れます。
        </p>
      )}
    </div>
  )
}
