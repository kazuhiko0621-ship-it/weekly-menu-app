import { useEffect, useMemo, useState } from 'react'
import { DeleteIcon, EditIcon } from './ActionIcons.jsx'
import { fetchBentoLog, deleteBentoLogEntry, updateBentoLogDate } from '../utils/bentoApi.js'

const DOW = ['日', '月', '火', '水', '木', '金', '土']

function formatDay(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`)
  return `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]})`
}

// 弁当ログ(サブタブ3)。食べた記録を日付ごとにまとめて表示する。
// 日付は行ごとに修正できる(消費ボタンを押し忘れて翌日に登録した場合などの訂正用)。
export default function BentoLogList({ refreshKey, onChanged }) {
  const [rows, setRows] = useState(undefined)
  const [editingId, setEditingId] = useState(null)
  const [savingId, setSavingId] = useState(null)

  function load() {
    fetchBentoLog()
      .then(setRows)
      .catch(() => setRows([]))
  }

  useEffect(load, [refreshKey])

  const groups = useMemo(() => {
    if (!rows) return []
    const byDate = new Map()
    for (const r of rows) {
      const list = byDate.get(r.eaten_on) ?? []
      list.push(r)
      byDate.set(r.eaten_on, list)
    }
    return Array.from(byDate.entries()).map(([date, items]) => ({ date, items }))
  }, [rows])

  async function handleDateChange(row, nextDate) {
    if (!nextDate || nextDate === row.eaten_on) {
      setEditingId(null)
      return
    }
    setSavingId(row.id)
    // 先に画面を更新しておく(別の日付グループへ移動する)
    setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, eaten_on: nextDate } : r)))
    try {
      await updateBentoLogDate(row.id, nextDate)
      onChanged?.() // 献立画面の「食べた弁当」表示も更新する
    } catch (e) {
      console.error(e)
    } finally {
      setSavingId(null)
      setEditingId(null)
      load()
    }
  }

  async function handleDelete(row) {
    if (!window.confirm(`「${row.name}」(${formatDay(row.eaten_on)})の記録を削除しますか？\n在庫は戻りません。`))
      return
    setRows((prev) => prev.filter((r) => r.id !== row.id))
    try {
      await deleteBentoLogEntry(row.id)
      onChanged?.()
    } finally {
      load()
    }
  }

  if (rows === undefined) return <p className="m3-empty">読み込み中…</p>

  if (rows.length === 0) {
    return (
      <p className="m3-empty">
        まだ記録がありません。
        <br />
        在庫一覧で「消費」すると、ここに記録されます。
      </p>
    )
  }

  return (
    <div className="bento-log">
      <p className="m3-supporting-text bento-log-total">全{rows.length}食</p>
      {groups.map((g) => (
        <div key={g.date} className="bento-log-group">
          <p className="bento-log-date">
            {formatDay(g.date)}
            <span className="bento-log-count">{g.items.length}食</span>
          </p>
          <div className="bento-log-card">
            {g.items.map((r) => (
              <div key={r.id} className="bento-log-row">
                {r.notion_url ? (
                  <a
                    className="bento-log-name bento-name-link"
                    href={r.notion_url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {r.name}
                  </a>
                ) : (
                  <span className="bento-log-name">{r.name}</span>
                )}

                {editingId === r.id ? (
                  <input
                    type="date"
                    className="bento-log-date-input"
                    defaultValue={r.eaten_on}
                    autoFocus
                    disabled={savingId === r.id}
                    onChange={(e) => handleDateChange(r, e.target.value)}
                    onBlur={() => setEditingId(null)}
                  />
                ) : (
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm"
                    onClick={() => setEditingId(r.id)}
                    aria-label="食べた日を変更"
                    title="食べた日を変更"
                  >
                    <EditIcon />
                  </button>
                )}

                <button
                  type="button"
                  className="icon-btn icon-btn-danger icon-btn-sm"
                  onClick={() => handleDelete(r)}
                  aria-label="記録を削除"
                >
                  <DeleteIcon />
                </button>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
