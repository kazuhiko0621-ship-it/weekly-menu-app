// Google Places API (New) の Autocomplete を使った店舗名検索。
// APIキーはブラウザから直接呼び出す(HTTPリファラー制限で保護する想定)。
const API_KEY = import.meta.env.VITE_GOOGLE_PLACES_API_KEY

// Googleが推奨する形式(query + query_place_id)でリンクを作る。
// place_idだけを渡す形式(q=place_id:...)はiOSアプリへの遷移時に
// 「一致する検索結果が見つかりませんでした」となることがあるため、
// 店名も一緒に渡して確実にヒットさせる。
export function mapsUrlForPlace(name, placeId) {
  const params = new URLSearchParams({ api: '1', query: name || '', query_place_id: placeId })
  return `https://www.google.com/maps/search/?${params.toString()}`
}

export function formatDistance(meters) {
  if (meters == null) return null
  if (meters < 1000) return `${Math.round(meters)}m`
  return `${(meters / 1000).toFixed(1)}km`
}

// 現在地(ブラウザのGeolocation)を1回だけ取得してキャッシュする。
// 取得できない/拒否された場合はnullを返し、距離順は使わず通常検索にフォールバックする。
let cachedPosition = null
let positionPromise = null

function getCurrentPosition() {
  if (cachedPosition) return Promise.resolve(cachedPosition)
  if (positionPromise) return positionPromise
  positionPromise = new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve(null)
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        cachedPosition = { latitude: pos.coords.latitude, longitude: pos.coords.longitude }
        resolve(cachedPosition)
      },
      () => resolve(null),
      { timeout: 5000, maximumAge: 5 * 60 * 1000 }
    )
  })
  return positionPromise
}

// Googleから返ってきたエラーを、画面に出せる日本語メッセージに翻訳する。
// 以前はconsole.errorに出すだけで[]を返していたため、
// 「検索結果0件」と「APIが止まっている」の区別が画面上でつかなかった。
// Google API共通のエラー理由コード(google.rpc.ErrorInfo の reason)ごとの説明。
// メッセージ本文の文字列一致より、このコードを見るほうが確実。
const REASON_MESSAGES = {
  BILLING_DISABLED:
    '請求先アカウントが無効です。無料トライアル終了後に起こる典型的な状態です。カードを再登録すれば復旧します(月1万件まで無料)。',
  ACCOUNT_STATE_INVALID:
    '請求先アカウントまたはプロジェクトが無効な状態です。無料トライアル終了・支払い停止が原因のことが多いです。',
  CONSUMER_SUSPENDED: 'プロジェクトが停止されています。Google Cloudの通知メールを確認してください。',
  CONSUMER_INVALID: 'プロジェクトが見つからないか削除されています。',
  SERVICE_DISABLED: 'Places API (New) がプロジェクトで有効になっていません。',
  API_KEY_SERVICE_BLOCKED: 'APIキーのAPI制限でPlaces API (New)が許可されていません。',
  API_KEY_HTTP_REFERRER_BLOCKED: 'APIキーのHTTPリファラー制限でブロックされました。',
  API_KEY_INVALID: 'APIキーが無効です。キーが削除・再生成された可能性があります。',
  API_KEY_EXPIRED: 'APIキーの有効期限が切れています。',
  RATE_LIMIT_EXCEEDED: 'レート上限に達しました。',
  RESOURCE_EXHAUSTED: '無料枠またはクォータの上限に達しました。',
}

function describePlacesError(status, data, rawBody) {
  const raw = data?.error?.message || rawBody || ''
  const reason = data?.error?.details?.find((d) => d.reason)?.reason ?? ''
  const lower = raw.toLowerCase()

  // 1) 理由コードが取れたらそれを最優先で使う
  if (reason && REASON_MESSAGES[reason]) {
    return { code: reason, message: REASON_MESSAGES[reason], raw }
  }
  // 2) 理由コードが無い場合はメッセージ本文から推測する
  if (lower.includes('billing')) {
    return { code: 'BILLING_DISABLED', message: REASON_MESSAGES.BILLING_DISABLED, raw }
  }
  if (lower.includes('referer') || lower.includes('referrer')) {
    return { code: 'API_KEY_HTTP_REFERRER_BLOCKED', message: REASON_MESSAGES.API_KEY_HTTP_REFERRER_BLOCKED, raw }
  }
  if (lower.includes('has not been used in project') || lower.includes('is disabled')) {
    return { code: 'SERVICE_DISABLED', message: REASON_MESSAGES.SERVICE_DISABLED, raw }
  }
  if (status === 429 || lower.includes('quota') || lower.includes('resource_exhausted')) {
    return { code: 'RESOURCE_EXHAUSTED', message: REASON_MESSAGES.RESOURCE_EXHAUSTED, raw }
  }
  // 3) どれにも当てはまらない場合は、生のレスポンスをそのまま見せる
  return {
    code: reason || `HTTP_${status}`,
    message: raw
      ? `Googleからの応答: ${raw}`
      : `HTTP ${status} が返りましたが、エラー内容が空でした。`,
    raw,
  }
}

// 戻り値は { results, error } 。errorがnullでなければ「0件」ではなく「失敗」。
export async function searchRestaurants(query) {
  if (!API_KEY) {
    console.warn('[places] VITE_GOOGLE_PLACES_API_KEY が設定されていません。')
    return {
      results: [],
      error: { code: 'NO_KEY', message: 'APIキーが設定されていません。', raw: '' },
    }
  }
  if (!query || query.trim().length === 0) return { results: [], error: null }

  const origin = await getCurrentPosition()

  const body = {
    input: query.trim(),
    languageCode: 'ja',
    regionCode: 'jp',
    // 以前は includedPrimaryTypes: ['restaurant'] で飲食店のみに絞り込んでいたが、
    // スパ・レジャー施設なども検索したいという要望があったため、
    // 種別による絞り込みは行わず、Google側の関連度判定に任せる
  }
  if (origin) {
    body.origin = origin
    // 現在地から半径5km圏内を優先しつつ、圏外の結果も除外はしない
    body.locationBias = { circle: { center: origin, radius: 5000 } }
  }

  try {
    const res = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': API_KEY,
        'X-Goog-FieldMask':
          'suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.distanceMeters',
      },
      body: JSON.stringify(body),
    })
    // JSONで来ない403(ゲートウェイがHTMLを返す等)でも内容を拾えるよう、
    // まずテキストで受け取ってからJSONとして解釈する。
    const rawBody = await res.text()
    let data = null
    try {
      data = JSON.parse(rawBody)
    } catch {
      data = null
    }
    if (!res.ok) {
      const error = describePlacesError(res.status, data, rawBody.slice(0, 300))
      console.error('places autocomplete error', res.status, error.code, rawBody)
      return { results: [], error }
    }
    const results = (data.suggestions ?? [])
      .filter((s) => s.placePrediction)
      .map((s) => {
        const p = s.placePrediction
        return {
          placeId: p.placeId,
          name: p.structuredFormat?.mainText?.text ?? '',
          address: p.structuredFormat?.secondaryText?.text ?? '',
          distanceMeters: p.distanceMeters ?? null,
        }
      })

    // origin(現在地)が取れているときだけ、近い順に並び替える
    if (origin) {
      results.sort((a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity))
    }
    return { results, error: null }
  } catch (e) {
    console.error('places autocomplete error', e)
    return {
      results: [],
      error: { code: 'NETWORK', message: 'ネットワークエラーで検索できませんでした。', raw: String(e) },
    }
  }
}
