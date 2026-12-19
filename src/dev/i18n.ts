// Dev panel text in Japanese / English. Dev builds only (imported by panel.ts, never by app code), so none of this reaches production.
// English is the key; the app's language (react-i18next, `nf:lang`) picks Japanese when it starts with "ja", anything else is English.
import i18n from '../i18n'
import type GUI from 'lil-gui'
import type { Controller } from 'lil-gui'

const JA: Record<string, string> = {
  // folders
  'notefall dev': 'notefall 開発パネル',
  'Mode': 'モード',
  'Hand blur': '手のモーションブラー',
  'Camera look': 'カメラの写り',
  'Real light': 'リアルな光',
  'Room (keys)': '部屋の光（鍵盤）',
  'Lit key sheet': '光る鍵盤の光源面',
  'Hit line': 'ヒットライン',
  'Preview quality': 'プレビューの画質',
  'Skin': '肌',
  'Skin: subsurface transport': '肌：内部の光の広がり',
  'Skin: light entering / leaving': '肌：光の入り方と出方',
  'Performance knobs (preview only)': '軽量化の調整（プレビューのみ）',
  'Readouts': '現在の値',
  'Samples': 'ピアノ音源',
  // mode
  'No audio (skip sample load)': '音なし（音源を読み込まない）',
  'Keyboard look (dev override)': '鍵盤の見た目（開発用の上書き：設定に従う / 標準 / 写実）',
  'Dev tools off (Ctrl+Alt+D)': '開発ツールを閉じる（Ctrl+Alt+D）',
  // hand blur
  'Px per sample': '1回分の描画あたりの移動量（px）',
  'Min px': 'ぼかし開始の最小移動量（px）',
  'Sample cap (0 = setting)': '描画回数の上限（0 = 設定どおり）',
  'Reset': 'リセット',
  'Current': '現在の値',
  // camera
  'Grain': 'ノイズ（粒子）',
  'Grain size (px @900)': 'ノイズの粒の大きさ（px・高さ900基準）',
  'Softness (px @1080)': 'ぼけ具合（px・高さ1080基準）',
  'Fringing (px, corner)': '色にじみ（px・四隅）',
  'Vignette': '周辺減光',
  'Channel overlap': '色チャンネルの重なり',
  'Tone curve per channel (keys, case, hands)': '色ごとのトーンカーブ（鍵盤・ケース・手）',
  'Tone curve exposure': 'トーンカーブの露出',
  'Channel mixing kept (0 = none)': '色の混ざり具合（0 = 混ぜない）',
  // real light
  'Show light sources': '光源を表示する',
  'Keep light on the keys when moving the sheet (retunes radiance)': '光源面を動かしても鍵盤の明るさを保つ（光の強さを自動調整）',
  'Emitter distance behind keys (wu)': '光源面の鍵盤からの奥行き（wu）',
  'Emitter bottom height (wu) — higher = black-key shadows reach the keys\' front': '光源面の下端の高さ（wu）。高いほど黒鍵の影が鍵盤の手前まで届く',
  'Emitter height (wu; top = bottom + height)': '光源面の高さ（wu・上端 = 下端 + 高さ）',
  'Emitter width (half) — also shadow softness': '光源面の幅（半分）。影のやわらかさにも効く',
  'Emitter radiance': '光源面の明るさ',
  'Emitter sideways offset (wu, + = right)': '光源面の横ずれ（wu・＋ = 右）',
  'Emitter directionality (cos^n)': '光源面の横方向の絞り（cos^n）',
  'Directionality from the nearest sheet point (1 = straight edges)': '横方向の絞りを光源面の最も近い点から測る（1＝縁がまっすぐ）',
  'Emitter vertical lobe (cos^m, 0 = Lambertian)': '光源面の縦方向の絞り（cos^m・0 = 均一）',
  'Emitter vertical lobe tilt down (deg)': '光源面の縦方向の下向き角度（度）',
  'Fallboard (case) on': '鍵盤の上のケースを使う',
  'Fallboard height (wu)': 'ケースの高さ（wu）',
  'Fallboard edge past the keys back (wu)': 'ケースの縁が鍵盤の奥から出る長さ（wu）',
  'Light on fade (s)': '光がつくまでの時間（秒）',
  'Light off fade (s, linear ramp; 0 = instant)': '光が消えるまでの時間（秒・0 = 即時）',
  'Black keys roughness (GGX)': '黒鍵の表面の粗さ（GGX）',
  'Copy values': '値をコピー',
  'Paste values': '値を貼り付け',
  'Reset all to preset': 'すべてプリセットの値に戻す',
  'Preset': 'プリセット',
  // preview quality
  'Composer MSAA': 'MSAA（エッジのなめらかさ）',
  'Max (4 on Metal)': '最大（Metalでは4）',
  '0 (off)': '0（オフ）',
  'Preview pixel ratio (max)': 'プレビューの描画の細かさ（上限）',
  '2 (full)': '2（最大）',
  'Adaptive ratio (lower while playing)': '重いときは自動で粗く描く',
  'Lower resolution for the filmed part only': '粗く描くのは撮影部分（鍵盤と手）だけ（ノーツや判定線は細かいまま）',
  // skin
  'Map LOD bias (0 = pixel footprint)': '肌テクスチャの粗さ（0 = 画素の大きさどおり）',
  'Micro relief': '肌のきめ（微細な凹凸）',
  'Micro relief slope': 'きめの凹凸の強さ',
  'Micro relief size (mm)': 'きめの大きさ（mm）',
  'Roughness variation': '表面の粗さのばらつき',
  'Oily lobe roughness': '油っぽい反射の粗さ',
  'Dry lobe roughness': '乾いた反射の粗さ',
  'Scatter-blurred diffuse normals': '拡散光に使う法線をぼかす',
  'Micro relief kept in diffuse': '拡散光に残すきめの量',
  'Crease occlusion': 'しわの陰影',
  'Crease occlusion (diffuse)': 'しわの陰影（拡散光）',
  'Crease occlusion (specular)': 'しわの陰影（反射光）',
  'Crease occlusion: map mip read (higher = only larger creases)': 'しわの陰影：読み取りの粗さ（大きいほど大きなしわだけ）',
  'Crease occlusion: span (texels)': 'しわの陰影：範囲（テクセル）',
  'Crease occlusion: gain': 'しわの陰影：強さ',
  // subsurface
  'Skin lighting at half resolution': '肌の光を半分の解像度で計算する',
  'Subsurface transport (screen space)': '肌の内部の光の広がり（画面上で計算）',
  'Strength (0 = none, 1 = the full profile)': '強さ（0 = なし、1 = 計測どおり）',
  'Width (1 = skin, mm scale)': '広がりの幅（1 = 肌のmm単位）',
  // entering / leaving
  'Fresnel: light entering the skin': 'フレネル：肌に入る光',
  'Fresnel: light leaving toward the camera': 'フレネル：肌からカメラへ出る光',
  'Hand shadow / AO / sheet march on the skin': '肌への手の影・接触の陰影・光源面の追跡',
  'Thin-part transmission (1 = derived)': '薄い部分の透け具合（1 = 計算どおり）',
  'Tissue attenuation red (1/mm)': '肌の中での光の減り方：赤（1/mm）',
  'Tissue attenuation green (1/mm)': '肌の中での光の減り方：緑（1/mm）',
  'Tissue attenuation blue (1/mm)': '肌の中での光の減り方：青（1/mm）',
  'Sheet diffuse: scattering normals (0 = geometric)': '光源面の拡散光：ぼかした法線の割合（0 = 形状のまま）',
  // perf knobs
  'Hand shadow rays': '手の影を調べる本数',
  'Hand shadow steps per ray': '手の影：1本あたりの確認回数',
  'Light through thin skin: steps': '薄い肌を透ける光：確認回数',
  'Key-top bounce shadow on hands: steps': '鍵盤からの照り返しの影：確認回数',
  'Hand lighting size (1 = full, 2 = half, 4 = quarter)': '手の光の計算の細かさ（1 = 等倍、2 = 半分、4 = 4分の1）',
  'Hand outline repair: width (0 = none)': '手の輪郭の補正：幅（0 = なし）',
  'Lit keys that light the hands (max)': '手を照らす光った鍵盤の数（上限）',
  'Lit keys that light the keys (max)': '鍵盤を照らす光った鍵盤の数（上限）',
  'Reach of a lit key\u2019s light (world units)': '光った鍵盤の光が届く距離（ワールド単位）',
  'Contact shade size (share of the picture)': '接触の陰影の計算の細かさ（画面に対する割合）',
  'Contact shade samples': '接触の陰影の計算回数',
  'Hand shadow map size (share of today)': '手の影の解像度（今の値に対する割合）',
  'Hand shadow softness search taps': '手の影のやわらかさ：探索回数',
  'Hand shadow edge taps': '手の影の縁：ぼかし回数',
  'Hand outline repair': '手の輪郭の補正',
  'Baked black-key shadows on the white keys': '白鍵に落ちる黒鍵の影を事前計算で出す',
  'Hand outline repair: cheap lighting': '手の輪郭の補正：軽い光の計算',
  'Lens blur taps': 'レンズぼかしの計算回数',
  'Hand shadow: skip a key whose light is below': '手の影：この明るさ以下の鍵盤の光は影の計算を省く',
  'Hand shadow: stop when fully blocked (same picture)': '手の影：完全に遮られたら計算を打ち切る（見た目は同じ）',
  'Key-top strip weights: once per frame': '鍵盤の照り返しの帯の明るさ：フレームごとに1回だけ計算する',
  'Key-top bounce shadow: four reads per path': '鍵盤の照り返しの影：奥行きの確認を経路ごとに4回にする',
  'Light through thin skin: depth difference': '薄い皮膚を通る光：表と裏の奥行きの差で求める',
  'Key-top bounce shadow: one path': '鍵盤の照り返しの影：経路を1本にする',
  '27 (today)': '27（今の値）',
  'Many lit keys: precision (shared hand shadows, faint far light)': '光った鍵盤が多いときの精度（手の影の共有・遠くの弱い光の省略）',
  'Lowest': '最低',
  'Low': '低',
  'Medium': '中',
  'High': '高',
  'Ultra (exact)': '最高（鍵盤ごとに正確）',
  'Reset all knobs to today': 'すべて今日の値に戻す',
  // readouts
  'fps': 'fps',
  'frameMs': 'フレーム時間（ms）',
  'hands': '手の状態',
  'hands motion': '手の動きの生成',
  'Test songs': 'テスト曲',
  'resident MB (decoded)': 'メモリ上の音源（MB）',
  'decoded count': 'デコード済みの数',
  'cache misses': 'キャッシュに無かった数',
  'delayed notes (live)': '遅れた音（演奏）',
  'late notes (song, 0)': '遅れた音（曲・0が正常）',
  'dropped notes (0)': '落ちた音（0が正常）',
  'decode queue': 'デコード待ち',
  'all resident (MIDI)': '全音源をメモリに保持（MIDI）',
  // dynamic strings
  'Reset this parameter': 'この値を元に戻す',
  'Copied to clipboard': 'クリップボードにコピーしました',
  'Clipboard blocked: values are in the console': 'クリップボードが使えないため、値はコンソールに出しました',
  'Paste failed: clipboard has no look values': '貼り付けできません：クリップボードに値がありません',
  'Reset to preset': 'プリセットの値に戻しました',
  'none (set NF_TEST_SONGS_DIR)': 'なし（NF_TEST_SONGS_DIR を設定してください）',
  'yes': 'はい',
  'no': 'いいえ',
}

export const devIsJa = (): boolean => (i18n.language ?? '').toLowerCase().startsWith('ja')
/** English label -> the current language's label (unknown text stays as written). */
export const tr = (en: string): string => (devIsJa() && JA[en]) || en

type Listener = () => void
const listeners = new Set<Listener>()
const onLang = () => listeners.forEach((l) => l())
i18n.on('languageChanged', onLang)
/** Runs `fn` on every language change; returns the unsubscribe. */
export function onDevLanguage(fn: Listener): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/**
 * Makes a whole panel follow the language: remembers every folder title, controller name and select option as written (English) and
 * rewrites them now and on each language change. Call once after the panel is built. Stored values and option VALUES are untouched.
 */
export function localizeGui(gui: GUI): () => void {
  type Sel = Controller & { _names?: string[]; $select?: HTMLSelectElement }
  const folders = [gui, ...gui.foldersRecursive()].map((f) => ({ f, en: f._title as string }))
  const ctrls = gui.controllersRecursive().map((c) => {
    const s = c as Sel
    return { c, en: c._name as string, opts: s.$select ? [...(s._names ?? [])] : null }
  })
  const buttons = [...gui.domElement.querySelectorAll<HTMLButtonElement>('button[title="Reset this parameter"]')]
  const apply = () => {
    for (const { f, en } of folders) f.title(tr(en))
    for (const { c, en, opts } of ctrls) {
      if (en) c.name(tr(en))
      if (opts) {
        const s = c as Sel
        s._names = opts.map(tr)
        s.$select?.querySelectorAll('option').forEach((o, i) => { o.textContent = s._names?.[i] ?? o.textContent })
        c.updateDisplay()
      }
    }
    for (const b of buttons) b.title = tr('Reset this parameter')
  }
  apply()
  return onDevLanguage(apply)
}
