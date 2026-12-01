/* global document, location */

const copy = {
  en: {
    language: 'Demo language',
    progress: 'Demo progress',
    badge: 'Synthetic demo',
    heading: 'Explore the synthetic demo',
    intro: 'Try the feedback workflow and explore fictional ranking and Local SEO examples. No account, API keys, or external service calls.',
    exampleNavigation: 'Demo sections',
    rankingLink: 'Ranking grid',
    seoLink: 'Local SEO example',
    surveyStep: 'Survey',
    draftStep: 'Review draft',
    doneStep: 'Finish',
    surveyTitle: 'Sample visit survey',
    surveyDescription: 'Choose a visit frequency and rating. The three text answers are fixed examples.',
    draftTitle: 'Preview the sample draft',
    draftDescription: 'This is preset sample text. Try the shorter version to see how a visitor can review wording before deciding whether to post.',
    doneTitle: 'Sample survey complete',
    doneDescription: 'The response appears in the history for this demo. No review was posted.',
    frequency: 'Visit frequency',
    rating: 'Rating',
    first: 'First visit',
    sometimes: 'Occasional visit',
    regular: 'Regular visit',
    skip: 'Skip',
    usedLabel: 'Service or product used',
    used: 'A cup of tea and a lemon biscuit.',
    highlightLabel: 'What stood out',
    highlight: 'The staff explained the tea options clearly.',
    improvementLabel: 'What could improve',
    improvement: 'A larger sign would make the pickup counter easier to find.',
    preview: 'Preview sample draft',
    draft: 'I had a cup of tea and a lemon biscuit. The staff explained the tea options clearly. A larger sign would make the pickup counter easier to find.',
    shortDraft: 'I had tea and a lemon biscuit. The tea options were explained clearly. A bigger pickup sign would help.',
    finish: 'Finish without posting',
    shorter: 'Use shorter wording',
    back: 'Back to survey',
    again: 'Try another response',
    fictional: 'Fictional store',
    store: 'Sample Café 01',
    history: 'Sample response history',
    empty: 'Complete the survey to see the latest sample response here.',
    memory: 'This page keeps only the latest sample response in memory. Reload or reset to clear it.',
    reset: 'Reset demo',
    fabricated: 'Fabricated · no measurements',
    rankingTitle: '3×3 ranking grid',
    rankingDescription: 'Nine imaginary points around Sample Café 01 illustrate example ranks and missing values.',
    rankingQuery: 'Fictional search term “tea café”',
    west: 'West',
    east: 'East',
    center: 'Center',
    north: 'North',
    south: 'South',
    unmeasured: 'Unmeasured',
    rankingNote: 'Unmeasured cells are intentionally left without a rank. They do not indicate absence from results.',
    seoTitle: 'Local SEO example',
    seoDescription: 'A sample review of Sample Café 01 using only invented store-owned information.',
    sampleDate: 'Sample snapshot date',
    sampleDay: 'October 15, 2026',
    sampleEvidence: 'Sample evidence',
    suggestedEdit: 'Suggested edit',
    hoursTitle: 'Saturday hours disagree',
    hoursEvidence: 'The sample store page lists 10:00–17:00. The sample staff schedule lists 09:00–16:00.',
    hoursEdit: 'Confirm Saturday hours with staff and update the store page to match.',
    pickupTitle: 'Pickup directions are missing',
    pickupEvidence: 'The sample store page says “Pickup available.” The sample staff guide says pickup is at the counter by the entrance.',
    pickupEdit: 'Add the counter location to the pickup instructions on the store page.',
  },
  ja: {
    language: 'デモの表示言語',
    progress: 'デモの進行状況',
    badge: 'サンプルデータのデモ',
    heading: 'サンプルデータで操作を試す',
    intro: 'アンケートの流れと、架空の順位グリッドやローカル SEO の例を確認できます。アカウントや API キーは不要で、外部サービスへの通信はありません。',
    exampleNavigation: 'デモの内容',
    rankingLink: '順位グリッド',
    seoLink: 'ローカル SEO の例',
    surveyStep: 'アンケート',
    draftStep: '口コミ文案',
    doneStep: '完了',
    surveyTitle: '来店アンケートのサンプル',
    surveyDescription: '来店頻度と評価を選んでください。残りの記述式3問には、あらかじめ回答例が入っています。',
    draftTitle: '口コミ文案のサンプルを確認',
    draftDescription: 'あらかじめ用意した文案です。短い文面に切り替えて、投稿を決める前に文章を見直す流れを試せます。',
    doneTitle: 'サンプルの回答が完了しました',
    doneDescription: '回答がデモの履歴に表示されました。口コミは投稿されていません。',
    frequency: '来店頻度',
    rating: '評価',
    first: '初めて',
    sometimes: 'ときどき利用する',
    regular: 'よく利用する',
    skip: '回答しない',
    usedLabel: '利用したサービスや商品',
    used: '紅茶とレモンビスケットをいただきました。',
    highlightLabel: '印象に残ったこと',
    highlight: 'スタッフが紅茶の種類をわかりやすく説明してくれました。',
    improvementLabel: '改善してほしいこと',
    improvement: '受け取りカウンターの案内がもう少し大きいと見つけやすいです。',
    preview: 'サンプルの文案を表示',
    draft: '紅茶とレモンビスケットをいただきました。スタッフが紅茶の種類をわかりやすく説明してくれました。受け取りカウンターの案内がもう少し大きいと見つけやすいです。',
    shortDraft: '紅茶とレモンビスケットをいただきました。紅茶の案内がわかりやすかったです。受け取り場所の表示が大きいと助かります。',
    finish: '投稿せずに終了',
    shorter: '短い文面を使う',
    back: 'アンケートに戻る',
    again: '別の回答を試す',
    fictional: '架空の店舗',
    store: 'サンプルカフェ 01',
    history: 'サンプルの回答履歴',
    empty: 'アンケートを完了すると、最新のサンプル回答がここに表示されます。',
    memory: '最新のサンプル回答だけをこのページのメモリに保持します。再読み込みまたはリセットで消去されます。',
    reset: 'デモをリセット',
    fabricated: '架空のデータ・実測なし',
    rankingTitle: '3×3 の順位グリッド',
    rankingDescription: 'サンプルカフェ 01 の周囲に配した架空の9地点で、順位と未計測の表示例を示します。',
    rankingQuery: '架空の検索語「紅茶 カフェ」',
    west: '西',
    east: '東',
    center: '中央',
    north: '北',
    south: '南',
    unmeasured: '未計測',
    rankingNote: '「未計測」は例として順位を表示していないマスです。検索結果に載っていないという意味ではありません。',
    seoTitle: 'ローカル SEO の例',
    seoDescription: 'サンプルカフェ 01 が自ら管理するという設定の架空の店舗情報だけを確認します。',
    sampleDate: 'サンプル情報の基準日',
    sampleDay: '2026年10月15日',
    sampleEvidence: '根拠のサンプル',
    suggestedEdit: '修正案',
    hoursTitle: '土曜日の営業時間が一致していない',
    hoursEvidence: '店舗ページの例では 10:00〜17:00、スタッフ用の営業予定表の例では 09:00〜16:00 です。',
    hoursEdit: 'スタッフに土曜日の営業時間を確認し、店舗ページに反映します。',
    pickupTitle: '受け取り場所の案内がない',
    pickupEvidence: '店舗ページの例には「店頭受け取り可」とあります。スタッフ向けの案内例では、入口横のカウンターが受け取り場所です。',
    pickupEdit: '店舗ページの受け取り案内に、カウンターの場所を追加します。',
  },
}

const requestedLocale = new URLSearchParams(location.search).get('lang')
const browserLocale = (navigator.languages ?? [navigator.language])
  .map((language) => language.toLowerCase().split('-')[0])
  .find((language) => language === 'en' || language === 'ja')
let locale = requestedLocale === 'en' || requestedLocale === 'ja' ? requestedLocale : browserLocale ?? 'ja'
let step = 'survey'
let shorterDraft = false
let latestResponse = null

const byId = (id) => document.getElementById(id)
const workflowTitle = byId('workflow-title')
const frequency = byId('frequency')
const rating = byId('rating')

function render() {
  const messages = copy[locale]
  document.documentElement.lang = locale
  document.title = `${messages.badge} · Kuchitoru Zero Community`

  for (const element of document.querySelectorAll('[data-copy]')) {
    element.textContent = messages[element.dataset.copy]
  }
  for (const element of document.querySelectorAll('[data-label]')) {
    element.setAttribute('aria-label', messages[element.dataset.label])
  }
  for (const button of document.querySelectorAll('[data-locale]')) {
    button.setAttribute('aria-pressed', String(locale === button.dataset.locale))
  }
  for (const item of document.querySelectorAll('[data-step]')) {
    const panel = item.dataset.step
    byId(panel).hidden = panel !== step
    if (step === panel) item.setAttribute('aria-current', 'step')
    else item.removeAttribute('aria-current')
  }

  workflowTitle.textContent = messages[`${step}Title`]
  byId('workflow-description').textContent = messages[`${step}Description`]
  byId('draft-text').textContent = shorterDraft ? messages.shortDraft : messages.draft
  byId('wording').setAttribute('aria-pressed', String(shorterDraft))

  byId('history-empty').hidden = latestResponse !== null
  byId('history-entry').hidden = latestResponse === null
  if (latestResponse) {
    byId('history-frequency').textContent = messages[latestResponse.frequency]
    byId('history-rating').textContent =
      latestResponse.rating === 'skip' ? messages.skip : `${latestResponse.rating} / 5`
  }
}

function showStep(next) {
  step = next
  render()
  workflowTitle.focus()
}

function startSurvey() {
  frequency.value = 'first'
  rating.value = '4'
  shorterDraft = false
  showStep('survey')
}

for (const button of document.querySelectorAll('[data-locale]')) {
  button.addEventListener('click', () => {
    locale = button.dataset.locale
    render()
  })
}
byId('preview').addEventListener('click', () => showStep('draft'))
byId('wording').addEventListener('click', () => {
  shorterDraft = !shorterDraft
  render()
})
byId('back').addEventListener('click', () => showStep('survey'))
byId('finish').addEventListener('click', () => {
  latestResponse = { frequency: frequency.value, rating: rating.value }
  showStep('done')
})
byId('again').addEventListener('click', startSurvey)
byId('reset').addEventListener('click', () => {
  latestResponse = null
  byId('history-frequency').textContent = ''
  byId('history-rating').textContent = ''
  startSurvey()
})

render()
byId('demo').hidden = false
