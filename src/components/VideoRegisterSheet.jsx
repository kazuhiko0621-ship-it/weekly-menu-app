import { useEffect, useMemo, useState } from 'react'
import { SLOTS, toDateKey } from '../utils/date.js'
import { fetchVideoDescription } from '../utils/youtubeApi.js'
import { extractIngredients, cleanTitle } from '../utils/recipeParse.js'
import { insertMeal } from '../utils/mealsApi.js'
import { addExtraItems } from '../utils/extraItemsApi.js'

// 動画から「献立」と「買い物リスト」を一度に登録する画面。
//
// Notionのレシピページは作らない。材料は手動登録の買い物メモとして入れるだけなので、
// 単位換算も材料マスタの新規作成も不要。ジャンル判定は quick-add が
// 既存の材料マスタと照合してやってくれる。
export default function VideoRegisterSheet({ video, onClose, onDone }) {
  const [name, setName] = useState(() => cleanTitle(video.title))
  const [dateKey, setDateKey] = useState(() => toDateKey(new Date()))
  const [slot, setSlot] = useState('dinner')
  const [desc, setDesc] = useState(undefined)
  const [items, setItems] = useState([]) // { text, checked }
  const [extra, setExtra] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let cancelled = false
    fetchVideoDescription(video.video_id)
      .then((d) => {
        if (cancelled) return
        setDesc(d ?? '')
        const { lines } = extractIngredients(d ?? '')
        setItems(lines.map((text) => ({ text, checked: true })))
      })
      .catch((e) => {
        if (cancelled) return
        console.error(e)
        setDesc('')
        setError('概要欄を取得できませんでした')
      })
    return () => {
      cancelled = true
    }
  }, [video.video_id])

  const parsed = useMemo(() => extractIngredients(desc ?? ''), [desc])
  const checkedCount = items.filter((i) => i.checked).length

  function toggle(i) {
    setItems((prev) => prev.map((it, idx) => (idx === i ? { ...it, checked: !it.checked } : it)))
  }

  function editItem(i, text) {
    setItems((prev) => prev.map((it, idx) => (idx === i ? { ...it, text } : it)))
  }

  async function handleSave() {
    if (saving) return
    if (!name.trim()) {
      setError('献立名を入力してください')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await insertMeal({
        date: dateKey,
        slot,
        name: name.trim(),
        notion_url: video.url, // 動画へ戻れるようにURLを持たせる
        source: 'youtube',
      })

      // 選んだ材料と、自由入力ぶんをまとめて買い物メモへ。
      // quick-add が改行区切りで分割し、材料マスタと照合してジャンルを付ける。
      const lines = [
        ...items.filter((i) => i.checked).map((i) => i.text.trim()),
        ...extra.split('\n').map((s) => s.trim()),
      ].filter(Boolean)
      let added = 0
      if (lines.length > 0) {
        const res = await addExtraItems(lines.join('\n'))
        added = Array.isArray(res) ? res.length : lines.length
      }
      onDone?.(`「${name.trim()}」を献立に登録し、買い物リストに${added}件追加しました`)
    } catch (e) {
      console.error(e)
      setError(`登録に失敗しました: ${e?.message ?? e}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <span className="sheet-title">献立と買い物に登録</span>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="閉じる">
            ×
          </button>
        </div>

        <div className="sheet-body">
          <p className="area-label">献立名</p>
          <input
            className="m3-text-field"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <p className="m3-supporting-text">動画のタイトルから整形した初期値です。</p>

          <p className="area-label">いつ食べる</p>
          <input
            type="date"
            className="m3-text-field"
            value={dateKey}
            onChange={(e) => setDateKey(e.target.value)}
          />
          <div className="picker-row">
            {SLOTS.map((s) => (
              <button
                type="button"
                key={s.key}
                className={slot === s.key ? 'chip active' : 'chip'}
                onClick={() => setSlot(s.key)}
              >
                {s.label}
              </button>
            ))}
          </div>

          <p className="area-label">
            買い物リストに入れる材料
            {items.length > 0 && <span className="label-count">{checkedCount}/{items.length}</span>}
          </p>

          {desc === undefined ? (
            <p className="m3-empty">概要欄を読み込み中…</p>
          ) : items.length === 0 ? (
            <p className="m3-supporting-text">
              概要欄から材料を見つけられませんでした。下の欄に直接入力してください。
            </p>
          ) : (
            <>
              {parsed.servings && (
                <p className="m3-supporting-text">概要欄の表記: {parsed.servings}</p>
              )}
              <div className="ingredient-list">
                {items.map((it, i) => (
                  <div className={`ingredient-row${it.checked ? '' : ' off'}`} key={i}>
                    <input type="checkbox" checked={it.checked} onChange={() => toggle(i)} />
                    <input
                      className="ingredient-input"
                      type="text"
                      value={it.text}
                      onChange={(e) => editItem(i, e.target.value)}
                    />
                  </div>
                ))}
              </div>
              <p className="m3-supporting-text">
                材料でないものはチェックを外してください。文字も直せます。
              </p>
            </>
          )}

          <p className="area-label">追加で買うもの(1行に1つ)</p>
          <textarea
            className="m3-text-field"
            rows={2}
            value={extra}
            placeholder="牛乳&#10;卵"
            onChange={(e) => setExtra(e.target.value)}
          />

          {error && <div className="m3-banner m3-banner-error">{error}</div>}
        </div>

        <div className="sheet-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            キャンセル
          </button>
          <button
            type="button"
            className="m3-filled-button"
            disabled={saving}
            onClick={handleSave}
          >
            {saving ? '登録中…' : '献立と買い物に登録'}
          </button>
        </div>
      </div>
    </div>
  )
}
