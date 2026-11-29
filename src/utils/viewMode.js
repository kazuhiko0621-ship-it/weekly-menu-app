// 検索結果や発掘リストの表示モード(文字だけの「リスト」/ 写真つきの「カード」)。
// 外出時の通信量を抑えられるよう既定はリスト。選択は端末に保存して次回も引き継ぐ。
// レシピ検索と発掘で同じ設定を共有する(ユーザーの意図は「データを節約したい」で同じため)。
const VIEW_KEY = 'menu-app:recipe-view'

export function loadViewMode() {
  try {
    return localStorage.getItem(VIEW_KEY) === 'card' ? 'card' : 'list'
  } catch {
    // プライベートブラウズ等で読めなくても動作には影響しない
    return 'list'
  }
}

export function saveViewMode(v) {
  try {
    localStorage.setItem(VIEW_KEY, v)
  } catch {
    // 保存できなくても画面は動く
  }
}
