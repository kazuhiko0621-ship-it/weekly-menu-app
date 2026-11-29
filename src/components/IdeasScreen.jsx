import { useState } from 'react'
import PopularMeals from './PopularMeals.jsx'
import WishlistScreen from './WishlistScreen.jsx'
import DiscoverScreen from './DiscoverScreen.jsx'
import NewVideosScreen from './NewVideosScreen.jsx'

// 「献立アイディア」タブ。4つのサブタブを切り替える。
//   人気献立     … よく作っているもの
//   発掘         … 登録済みなのに作っていないもの(逆の視点)
//   新作         … いつも見ているYouTubeチャンネルの新着
//   食べたいリスト … 手動でためたもの
export default function IdeasScreen({ onAddWishlistItem, onAdded, refreshKey }) {
  const [sub, setSub] = useState('popular')

  return (
    <div className="ideas-screen">
      <div className="m3-tabs m3-tabs-scroll">
        <button
          type="button"
          className={`m3-tab${sub === 'popular' ? ' selected' : ''}`}
          onClick={() => setSub('popular')}
        >
          人気献立
        </button>
        <button
          type="button"
          className={`m3-tab${sub === 'discover' ? ' selected' : ''}`}
          onClick={() => setSub('discover')}
        >
          発掘
        </button>
        <button
          type="button"
          className={`m3-tab${sub === 'videos' ? ' selected' : ''}`}
          onClick={() => setSub('videos')}
        >
          新作
        </button>
        <button
          type="button"
          className={`m3-tab${sub === 'wishlist' ? ' selected' : ''}`}
          onClick={() => setSub('wishlist')}
        >
          食べたい
        </button>
      </div>

      {sub === 'popular' && <PopularMeals onAdded={onAdded} />}
      {sub === 'discover' && <DiscoverScreen onAdded={onAdded} />}
      {sub === 'videos' && <NewVideosScreen />}
      {sub === 'wishlist' && (
        <WishlistScreen onAddNew={onAddWishlistItem} refreshKey={refreshKey} />
      )}
    </div>
  )
}
