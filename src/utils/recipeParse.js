// YouTubeの概要欄から「材料らしい行」を取り出す。
//
// 概要欄の書式はチャンネルごとにばらばらなので、完璧な抽出は狙わない。
// 拾いすぎる方向に倒しておき、画面側でチェックを外して捨ててもらう前提。
// (取りこぼすと手入力が必要になるが、余計に拾っても外すだけで済むため)

// 分量の表記。これを含む行は材料行の可能性が高い。
const QUANTITY = new RegExp(
  [
    '[0-9０-９]+(\\.[0-9０-９]+)?\\s*(g|kg|ml|cc|l|リットル|グラム|キロ)',
    '[0-9０-９]+(\\.[0-9０-９]+)?\\s*(個|本|枚|玉|片|かけ|束|袋|パック|缶|尾|丁|株|房|切れ|人分|合)',
    '(大さじ|小さじ|カップ)\\s*[0-9０-９]',
    '[0-9０-９]+\\s*/\\s*[0-9０-９]+', // 1/2 など
    '[0-9０-９]+(\\.[0-9０-９]+)?\\s*~\\s*[0-9０-９]',
  ].join('|'),
  'i'
)

// 分量が数値でないもの
const VAGUE = /(適量|少々|ひとつまみ|ひとつかみ|ふたつまみ|お好みで|適宜|ひとかけ|少量|好みで)/

// 材料ではないと分かる行
const NOISE = [
  /https?:\/\//i,
  /^[#＃]/,
  /^\s*[0-9０-９]{1,2}\s*[:：]\s*[0-9０-９]{2}/, // 0:00 のタイムスタンプ
  /(チャンネル登録|高評価|コメント|メンバーシップ|サブチャンネル|お問い合わせ|ご依頼|公式|SNS|twitter|instagram|tiktok|note|amazon|楽天|提供|PR|書籍|レシピ本)/i,
  /^[-=–—━─*＊・\s]+$/, // 区切り線だけの行
]

// 「材料」節の始まりと終わり
const START = /(材料|材 料|ざいりょう|【材料】|◆材料|■材料)/
const END = /(作り方|つくり方|手順|作成手順|調理|レシピ|工程|下準備|ポイント|コツ|【作り方】)/

function isNoise(line) {
  return NOISE.some((re) => re.test(line))
}

/**
 * 概要欄から材料候補の行を取り出す。
 * @returns {{lines: string[], servings: string|null, usedSection: boolean}}
 */
export function extractIngredients(description) {
  const raw = (description ?? '').replace(/\r\n?/g, '\n')
  if (!raw.trim()) return { lines: [], servings: null, usedSection: false }

  const all = raw.split('\n').map((l) => l.trim())

  // 「材料」見出しがあれば、そこから「作り方」までを対象にする。
  // 見出しが無ければ全体を見る。
  let from = 0
  let to = all.length
  let usedSection = false
  const startIdx = all.findIndex((l) => l.length <= 30 && START.test(l))
  if (startIdx >= 0) {
    from = startIdx + 1
    usedSection = true
    const rel = all.slice(from).findIndex((l) => l.length <= 30 && END.test(l))
    if (rel >= 0) to = from + rel
  }

  // 「2人分」などの分量表記を拾っておく(献立名の参考に出す)
  let servings = null
  const sv = raw.match(/([0-9０-９]+\s*[~〜]?\s*[0-9０-９]*)\s*人[分前]/)
  if (sv) servings = sv[0].trim()

  const seen = new Set()
  const lines = []
  for (const line of all.slice(from, to)) {
    if (!line || line.length > 40) continue
    if (isNoise(line)) continue
    if (!QUANTITY.test(line) && !VAGUE.test(line)) continue

    // 行頭の記号と、材料名と分量のあいだの余白を整える
    const cleaned = line
      .replace(/^[・･\-–—*＊●○◆◇□■▪️☆★\s]+/, '')
      .replace(/[…‥]+/g, ' ') // 「鶏むね肉…300g」の区切りを空白にする
      .replace(/[:：]+/g, ' ')
      .replace(/[\s　]+/g, ' ')
      .replace(/^[【\[]|[】\]]$/g, '')
      .trim()
    if (!cleaned) continue
    // 「材料」見出しそのものや人数表記は除く
    if (/^材料/.test(cleaned) || /^[0-9０-９]+\s*人[分前]$/.test(cleaned)) continue

    const key = cleaned.replace(/\s/g, '')
    if (seen.has(key)) continue
    seen.add(key)
    lines.push(cleaned)
  }

  return { lines, servings, usedSection }
}

// 動画タイトルは装飾が多いので、献立名の初期値として読みやすく整える。
// あくまで初期値で、画面上で編集できる。
export function cleanTitle(title) {
  let t = (title ?? '').trim()
  t = t.replace(/[【\[][^】\]]*[】\]]/g, ' ') // 【至高】などの装飾を外す
  t = t.replace(/[|｜#＃].*$/, ' ') // 以降のハッシュタグや区切り
  t = t.replace(/[!！?？]+/g, ' ')
  t = t.replace(/\s+/g, ' ').trim()
  return t || (title ?? '').trim()
}
