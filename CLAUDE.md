# Confluence Feed Reader — 開発用プロンプト

このファイルは、このリポジトリに機能を足す・直すときに最初に読む前提知識です(Claude Code はリポジトリを開くと自動で読み込みます)。人が読んでも分かるように書いています。現在の版は **v2.25.2**。

---

## 1. これは何か

- Confluence Server / Data Center のページに HTML マクロで埋め込む、TweetDeck 型の更新リーダー
- グループ(=タイムライン、列)ごとに、スペース・編集者・ラベルの条件でページ(とコメント)の更新を取得し、ページ単位で既読を管理する
- グループは「大カテゴリ」にまとめ、大カテゴリが2つ以上あるとタブで切り替える
- 利用者は1人(作者)が中心。社内の Confluence で、複数の PC から使う

### 守っている前提

- **1ファイル・外部依存なし**: 本体は `feed-reader.js` だけ。ライブラリや CDN は使わない(Google Fonts の読み込みだけは例外。`data-fonts="off"` で止められる)
- **Shadow DOM で閉じる**: スタイルはすべてマクロの中に閉じ、Confluence のページを汚さない。キー入力はマクロの境界で止めて、Confluence のショートカットを動かさない
- **Confluence には読むだけ**(既読と設定の同期に使う「同期ページ」の content property への書き込みを除く)
- **表示を待たせない**: ページ一覧はブラウザの控え(IndexedDB)から先に出し、取得・同期は裏で行う
- **文言・コメントは日本語**: 画面の文言は「です・ます」で短く。専門用語より操作の言葉(「既読にする」「取り直す」)。コード中のコメントも日本語で、「なぜそうしているか」を書く

---

## 2. ファイル構成

| パス | 内容 |
| --- | --- |
| `feed-reader.js` | 本体(約4100行)。Confluence のページに添付する |
| `macro-timeline.html` | タイムライン表示用の HTML マクロの中身(`data-cfr="board"`) |
| `macro-settings.html` | グループ設定用の HTML マクロの中身(`data-cfr="settings"`) |
| `README.md` | 利用者向けの説明(設置手順・同期ページ・操作・属性)。機能を変えたら必ず更新する |
| `stress/stress.html` | 負荷検証ページ。偽の Confluence REST を内蔵し、本番と同じ `feed-reader.js` を動かす |
| `stress/feed-reader.js` | ルートの `feed-reader.js` と**同じもの**(コピー)。変更のたびにコピーする |
| `stress/related-page.html` | 小窓の「前のページに戻る」を試すためのダミーページ |

Confluence 上のページ構成(利用者側): JS置き場ページ(`feed-reader.js` を添付)/ 設定ページ(設定マクロ)/ 表示ページ(タイムラインマクロ)/ 同期ページ(空のページ。content property だけを置く)。

---

## 3. `feed-reader.js` の地図(上から順に)

全体が1つの即時関数。`window.CFR` に公開 API(`version`, `scan`, `stores`, `clearCache`, `clearState`, 検証用フック)を置く。

| 区画 | 主な中身 |
| --- | --- |
| 先頭コメント | 概要と data 属性の一覧(保存・同期の説明は古い。正確な仕様はこのファイルと README) |
| 定数 | `DEFAULTS`(days 30・limit 50・max 500・concurrency 3)、`HEIGHTS`/`WIDTHS`/`LIMITS`/`MAXES`、色、SVG アイコン、**ファビコン**(`faviconSvg` / `setFavicon`)、`applyStateColors` |
| utils | `esc`, `cqlStr`, `sinceDate`, `relTime`, `describe`, **`normalizeState`**(状態の正規化。新しい項目は必ずここに足す), `rowsOf`(カテゴリ順の行), `mergeRead` |
| `ConfluenceSource(opts)` | REST の窓口。`api()`(timeout・204 対応)、`buildCQL()`、`collect()`(ページ送り・差分取得の打ち切り)、`toPage`/`toComment`(カードの形へ)、`fetchTimeline`、`searchUsers`、`listSpaces`、property の `listProps`/`getProp`/`putProp`/`deleteProp`/`putKeepalive` |
| IndexedDB | DB `cfr-cache` v2。store `lists`(取得結果の控え)と `state`(既読と設定・同期の記録)。`stateGet`/`stateUpdate`(読んで合わせて書く)。使えなければ localStorage → メモリ |
| 既読の詰め方 | `PROP`(keepDays 14・tombDays 7・epoch 2020-01-01)、`packRead`/`unpackRead`、`SPLIT`(16 分割・30000 文字)、`shardOf`、`unpackState`、**`mergeStates`**(構成と見え方を別々に合わせる) |
| `createStore(opts)` | **状態の中心**。取得キュー、控え、既読操作、保存、同期。`getStore(opts)` で `data-profile` ごとに1つ共有 |
| `CSS` | すべてのスタイル(ライト/ダークのトークン)。Shadow DOM に入れる |
| マクロ共通 | `readOpts(el)`(data 属性)、`ensureFonts`、`setupShadow`、`applyTheme`、`makeToast` |
| `createViewer` | ページの小窓(PiP)。iframe で Confluence のページを開く。ドラッグ・リサイズ・別ウィンドウ(Document PiP)・前のページに戻る |
| `mountBoard(el)` | タイムライン。上部バー(未読数・検索・既読のグループを隠す・リンク `renderLinks`・タブ)、列、カード、スクロール、固定バー |
| `mountSettings(el)` | 設定画面。グループの一覧と編集、カテゴリ、「表示・取得の設定」(リンク・高さ・横幅・件数・テーマ・色・ページの開き方・保存先・書き出し/読み込み) |
| scan & boot | `.cfr-mount[data-cfr]` を探してマウント。800ms 後にもう一度探す |

---

## 4. 状態(`store.state`)

```
{
  categories: [{ id, name, collapsed }],
  timelines:  [{ id, name, categoryId, spaces[], editors[], editorMode:"period"|"last",   // 以前の match は使わない(すべて period へ)
                 labels[], labelMatch:"any"|"all", color, includeComments,
                 view:"unread"|"new"|"updated"|"all", unreadOnly, editorNames{} }],
  read:       { "<pageId>": { v:<既読時の版。0 は未読に戻した記録>, t:<操作時刻ms> } },
  editorHistory: [{ username, displayName }],
  important:  [{ username, displayName }],   // 重要な更新者(構成)。最終更新者か p.by が当てはまるカードに「優先度：高」(store.isImportant)
  spaceHistory: [{ key, name }],             // グループに設定したことがあるスペース(構成)。編集画面の候補。ほかは検索(spaceHits)で足す
  links:      [{ id, text, url }],   // 検索バーの下のリンク(構成。normalizeLinks で http(s) と / 始まりだけ許す。30 個まで)
  display:    { height, width, limit, max, theme, hideEmpty, cardDiff /* false = 更新のカードに変更点を出さない */, openIn, unreadColor, updatedColor },  // null は既定
  settingsAt, structAt, viewAt   // 設定の変更時刻(下の「設定の合わせ方」)
}
```

- **未読**: `read[id]` がない、または `read[id].v < ページの版`。**更新**: 既読にしたあと版が上がったもの(`isUpdated`)
- 既読はページ単位で全グループ共通。同じページが複数のグループに出ていれば、どこで既読にしても全部で既読
- **設定の合わせ方**: 「構成」(カテゴリ名と並び・グループの条件・editorHistory・links・important・spaceHistory)と「見え方」(display・列の view・カテゴリの collapsed)を `structSig` / `viewSig` で別々に比べ、それぞれ `structAt` / `viewAt` の新しい方を残す。表示を切り替えただけのタブが、古い構成で上書きしないため
- **状態に項目を足すとき**: `normalizeState`(既定値と検証)→ 構成か見え方かを決めて `structSig` か `viewSig` に入れる → 個別の合わせ方が要るなら `mergeStates` → `settingsOf`(同期ページへ送る形)に含まれるか確認

---

## 5. 取得

- グループごとに CQL を作って `/rest/api/content/search` をページ送りで取得。`type = page`(と `includeComments` なら `type = comment`)、`lastmodified >= 期間`、`space in`、`contributor in`、`label`。**ブログ記事(blogpost)はまだ取っていない**
- 編集者の判定(`editorMode`): CQL の `contributor` は過去の編集者も含むので、候補を集めるだけに使う
  - `last`: 最終更新者で絞り直す
  - `period`(既定): 最終更新者が一致すれば採用。違うページは版の履歴(`/rest/experimental/content/{id}/version`、だめなら `/rest/api/content/{id}/version`)で「期間内にその人の版があるか」を確かめる(`editInPeriod`)。見つかればカードに `p.by = { username, displayName, at }`
  - 履歴の確認は取得の列を待たせない: `fetchTimeline` は覚えている答えだけ使い、残りを `unchecked` で返す → ストアの `queueChecks` が裏で順に確かめ(全体で同時2本・グループを順番に回す・開いているタブを先に)、当てはまったページを列に足す(列の描き直しは `emitPagesSoon` で列ごとに 1.5 秒にまとめる)。残り数は `s.checking[tlId]`。当てはまらなかった確認は `emit("checking")` で、ボードは列の「残り n 件」(`.check-left`)の文字だけ書き換える(設定画面と固定バーは無視)。1件ごとに列を描き直すと、裏の確認の数分間ずっと重かった
  - 答えは `ページID:版` ごとに覚え(`histMemo`)、控え(IndexedDB `lists` の groups[mk].hist と by)にも残す。版が変わらなければ読み直さない
  - 履歴 API が 404/403 なら `source.historyOff` で最後に更新した人だけに戻す
- 取得キュー: 同時 `concurrency`(既定3)。列ごとに `queued → loading → done/error`。`emit("status"|"progress"|"pages", tlId)`
- **控えと差分取得**: 結果は IndexedDB の `lists` に控え、次に開いたときは控えを先に表示。差分取得は「前回の取得開始の10分前」より古いものが出たら打ち切り(`CACHE.overlapMs`)。6時間ごと・条件が変わったとき(`sigOf`)・手動で全件を取り直す(`fullEveryMs`)
- 上限: 1回の取得件数 `limit`、1グループの上限 `max`(ページとコメントで別々)
- タブ表示では、開いているタブのカテゴリを先に取得する(`store.focusRow`)

---

## 6. 保存と同期(重要。いじる前に読む)

### このブラウザ(本体)

- 既読と設定の本体は IndexedDB の `state` store、キー `origin|ユーザー名|profile`。表示はいつもここから
- `scheduleSave()` → 200ms 後に `flush()` → `saveLocal()` が「読んで合わせて書く」(別のタブの既読・設定も合わせ、新しい設定ならこのタブにも反映)
- 残すルールは同期ページと同じ(`reduceRead`: 表示期間+14日を過ぎて表示されていないページ、7日より前の「未読に戻した」記録、120日より前を消す。`keepLikeProps`: 16 分割で各 30000 文字まで)
- 同じブラウザの別タブには BroadcastChannel で知らせ、画面に戻ったときも読み直す(止まっていたタブ対策)

### 同期ページ(PC の間)

- `data-sync-page`(なければ `data-settings-page`)のページの content property 18 個:
  - `cfr-meta`: 設定 `{ f:3, s: settingsOf(state) }`
  - `cfr-read-0`〜`f`: 既読を `shardOf(id)` で 16 分割 `{ r:"id36.v36.t36,..." }`
  - `cfr-last`: 最後に書いた PC と最近の既読の操作 `{ pc, at, v:{各 property の版}, j:"<操作>", js:<j が含む始まり> }`
- **同期ページへの通信は1回20秒以上かかる前提**で作っている:
  - 通信はブラウザ全体で1つずつ(`runSync` + Web Locks)。打ち切り2分、失敗したら1/5/15分後に再試行
  - **書く**: 既読を付けると8秒ためて(最大30秒)、`cfr-last` のジャーナル `j` に足して1回だけ書く。設定の変更(`markMeta`)はためずにすぐ書き、閉じるときも keepalive で `cfr-meta` を送る。`j` が約24KB(`JMAX`)を超えたら 16 個に書き移して空にする。未送信の分(`pend`)はブラウザに記録し、閉じるときは keepalive で送る
  - **読む**: 開いたとき・30秒以上たって戻ったとき(`recheckAfter`)・見えている間は3分ごと(`pollEvery`)に `cfr-last` だけ読む(`check`)。前回より新しければ `j` から取り込み(`takeLast`)、`j` で足りないときだけ版の変わった property を読む(`pullChanged`)
  - **書いている間の変更**: 書き込み中に設定がまた変わったら、`metaGen` で見分けて未送信の印を残し、次の書き込みで送る(以前は印が消え、後の変更が届かなかった)
  - **ぶつかったとき**: 書いて 409(版ずれ)なら、今の内容を読んで合わせてから書く(既読は操作の新しい方、設定は構成/見え方ごとに新しい方)
  - 初めての PC(ブラウザに記録なし)は同期ページ全体を読む(`pullAll`)。同期ページが空なら以前の保存先(設定ページ)から引き継ぐ
- PC はブラウザごとの名札(`localStorage cfr-pc:<origin>`、検証では `window.CFR_PC_ID`)で見分ける
- 設定ページの「保存先」に、未送信の数・最後に成功/確認・同期ページの応答時間・この PC・最後に書いた PC を出す

---

## 7. 描画(`mountBoard`)

- `store.on(emit)` → `schedule(why, id)` → rAF で `flushRender()`。
  - `read` は該当ページを含む列だけ `updateCol`。`status/progress/pages` はその列だけ
  - 列が出る・消えるとき(`wantShown` と DOM が食い違うとき)だけ全体を `render()`
  - `saved` は上部バーの集計(`updateSummaries`)だけ
- `render()` は列の縦横スクロール位置とページのスクロール位置を保って描き直す
- 列のカードは最初 `CHUNK`(40)件だけ描き、列を下へスクロールしたら足す(`showMore`)
- **タブ**: `tabMode()` = 行(カテゴリ)が2つ以上。すべてのカテゴリの列を横一列(`.strip-cols`、カテゴリごとに `.strip-group` と見出し `.cat-label`。設定画面のカテゴリ一覧の `.cat-group` と名前を分ける。同じ名前だと2つ目以降が下にずれた)に並べ、タブはその位置へスクロールするだけ(`selectRow` は描き直さない。タブで隠すと見落とすため。利用者の指示)。横スクロールで左端のカテゴリをタブの選択にする(`spyStrip`。`store.focusRow` も合わせる。タブを押した直後 0.9 秒は揺れないよう止める。その間に描き直したら、なめらかなスクロールが止まるので `render` の最後で目的の位置に直接置く)。選んだ位置は覚えない(開くたびに最初から)。「既読のグループを隠す」がオンで未読の列がないカテゴリのタブは押せない(`rowEnabled`)
- **画面の外は描かない**: 横一列の列(`.strip-cols .col`)と列の中のカード(`.col-body .card`)に `content-visibility: auto`。列とカードが多くても配置と描画を省ける(以前は描画だけで 36% の時間を使っていた)
- **列の高さ**: 設定 → `data-height` → 画面に合わせる(`fitHeight`。リサイズで追従)
- **固定バー**: `position: sticky` ではなく、上端を越えたら JS で `fixed` にする(Confluence 側の overflow 対策)。位置・幅は整数 px
- **スクロール**: 列の上では縦は列の中だけ。列がスクロールしないときはページへ。横は大カテゴリの行を動かす(縦ホイールで左右に動かす案は利用者の指示で戻した。代わりにカテゴリの見出しの右に「▶」= 1グループ(列)ぶん右へ `.cat-next`、`data-act="col-next"` で `nextColumn`。大カテゴリ単位ではない(利用者の指示)。右端では `updateNextButtons` で押せなくする)。列スクロール中はカードのホバーを止める(`.col.scrolling`)
- **小窓**: カードを押すと `openInViewer`(既読にする)。「新しいタブで開く」は押した時点で表示中のページ(`shownUrl`。中のリンクをたどった先)を開く。小窓で表示中のカードは未読の表示でも残し、別のページに移るか閉じると消える。小窓の中では Confluence のショートカットを止め、J/K/B/Esc を小窓の操作にする
- **更新のカードの変更点**(別の画面は作らない。利用者の指示でカテゴリ表示に組み込んだ): `store.isUpdated(p)` のカードだけ(`cardDiffHtml`)。比べる版は `cardBase`(前に読んだ版→今の版)、結果は `diffCache`(`ページID:比べる版:今の版`)。
  - 本文は `source.getBody(id, version)`(`?expand=body.storage,version` と `status=historical&version=N`、だめなら experimental の版 API)。保存時の「変更内容」メモ(版の履歴)は出さない(利用者の指示で外した)。`histSlot(fn, true)` で履歴の確認より先に通す
  - 差分は `DIFF`(AI なし): `units` でストレージ形式を見出しの道筋つきの単位(文・見出し・表の行・画像・コード)に分け、`seq` で比べ(共通の頭と尻を除き、両方に1回だけ出る文を目印に区切る patience diff → 小さな範囲だけ `_lcs`。全体を LCS にすると長い仕様書で 10 秒以上止まった)、同じ場所の消えた文と増えた文を `similar`(2文字組は覚える)で組にして書き換え(大きなまとまりでは前後 8 件とだけ組にする。`inline` で語の単位の差、301 件目からは計算しない。ほぼ全部変わったら `split`)。比べるのは `diffChain` で1つずつ、合間に操作を通す。検証用に `CFR.diff`
  - 見えてきたカードから読む(`observeCardDiffs`。`updateSummaries` と `showMore` から呼ぶ)、終わったら `patchCardDiffs` でそのページのカードの `.cd` だけ差し替え。「ほか n 件」は `cardExpanded`。`display.cardDiff === false` で出さない
- **ファビコン**: `updateSummaries` のたびに未読の有無で点の色を変える(`setFavicon`)

---

## 8. 機能を足すときの手順

1. **どこに入るか決める**: 取得条件なら `ConfluenceSource`(`buildCQL`/`fetchTimeline`)とグループの編集画面(`renderEditor`)、表示なら `mountBoard`、保存する設定なら状態(上の「状態に項目を足すとき」)
2. **設定画面**: グループの項目は `renderEditor`、全体の項目は `renderDisplay`。クリックは `data-act` で振り分け
3. **README を更新する**: 「主な操作」「保存について」「任意の属性」など該当箇所。利用者が読む文書なので、仕組みより「何が起きるか」を書く
4. **版を上げる**(下の「リリース」)
5. **負荷検証ページで確かめる**(下の「テスト」)。偽 REST に足りない API があれば `stress/stress.html` の `window.fetch` の差し替えに足す

### 注意すること(過去に踏んだもの)

- **変形でにじむ**: Chrome は transform や小数 px の位置にある文字をにじませる。文字のある要素に transform のアニメーションを付けない。位置は整数 px
- **フォーカス**: 描き直しでフォーカスが本体に落ちると Confluence のショートカットが動く。`render` と小窓は必ずマクロ内にフォーカスを戻している
- **キャッシュ**: 利用者が JS を差し替えたら、両方のマクロの `?v=` を上げないとブラウザが古い JS を使い続ける。不具合報告では、まずコンソールの `CFR.version` を確認してもらう
- **content property は1つ 32KB**。書き込みのたびに版が上がり、同期ページは重くなっていく(README「同期ページが重くなったら」)
- **通信の詰まり**: ブラウザの同一ホスト同時接続(6本程度)を同期で占有しない。同期ページへの通信を並列にしない
- **既読の共有**: 既読はページ単位で全グループ共通。グループごとに既読を分けたい要望が出たら、データの持ち方から変える必要がある

---

## 9. テスト(負荷検証ページ)

- `stress/stress.html` を静的サーバーで開く。版ごとの本文も偽 REST が作る(`bodyOf(id, v)`。版が上がるたびに文の書き換え・追加・削除・表の行・画像・書式だけの変更を1つずつ重ねる。見本は「報酬システム仕様」v4→v5 で 999→1500。`window.__fakeBody`)。仮データの中身(既読の初期値・本文など)を変えたら `stress.html` の `SEED` を上げる(開いたときに古いブラウザの記録を一度だけ消す。既読の初期値は記録がないときだけ使われるため、上げないと新しい見本が出ない)。「更新シミュレーション」は3件中2件を既読のページにして、変更点つきの更新のカードを作る。偽の REST で、ページ数・グループ数・応答の遅さ・**同期ページの応答時間**を変えられる。PC A / PC B を切り替えて同期を試せる(PC B はブラウザの記録も別)
- 自動テストは Playwright(Chromium)で行う。気をつけること:
  - `python3 -m http.server` は文字コードを付けないので、`<!doctype html><meta charset="utf-8">` を先頭に足したコピーを開く
  - サーバーは**テストと同じコマンドの中で**起動する(コマンドをまたぐと止まる)
  - ストアは `Array.from(CFR.stores.values())[0]`、タイムラインの Shadow DOM は `document.querySelector('.cfr-mount[data-cfr=board]').shadowRoot`
  - 同期ページの通信は `window.__propStats`(同時数・リクエスト一覧)で確かめられる
- 変更したら最低限ここを確かめる: 表示まで(控えから1秒以内)、既読の反映、タブ、設定ページで足したグループが表示ページに出る、同期(初回・書き込み1回・取り込み1回・ぶつかり)

---

## 10. リリース

1. 版を上げる: `feed-reader.js` の `CFR.version`、両マクロの `?v=`、README の見出しと「更新するとき」の `?v=`、`stress/stress.html` の `feed-reader.js?v=`
2. `stress/feed-reader.js` にコピーする
3. ブランチを切ってコミット(メッセージは日本語。何を・なぜ)、push、プルリクエスト(main へ)、**そのまま main へマージする**(利用者の指示。確認は不要)
4. 配布用に `feed-reader.js`・両マクロ・README を zip にする(zip はリポジトリに入れない)
5. 負荷検証のアーティファクト(「Feed Reader 負荷検証」)に `stress/stress.html` と `stress/feed-reader.js` を上げ直す

---

## 11. やりかけ・候補(まだ入っていないもの)

- **ブログ記事・掲示板の更新を追う**: CQL に `type = blogpost` を足す(グループの「ブログも含める」)。特定ページの下だけ(`ancestor = <ID>`)や、特定ページのコメントだけに絞る条件。アプリ独自の投稿は、その種類が CQL で出るか確かめてから
- **読まなくてよい更新を減らす**: 自分の更新を未読にしない(最終更新者が `store.user`)、小さな編集(Confluence の「通知しない」保存)を未読にしない、ページ・人のミュート
- **自分に関係するものを先に**: 作成者・編集者・コメント・メンション・ウォッチが自分のページに印(CQL の `creator`/`contributor`/`mention`/`watcher = currentUser()`)
- **溜まった未読の整理**: 一定期間で自動的に既読、「これより古いものを既読」
- **守るグループ**: ほかのカテゴリでまとめて既読にしても、指定したグループに入っているページは未読のまま残す
- **後で読む**: Confluence の「保存して後で読む」(お気に入り)と連携
- 設定ページに読み込まれている版(`CFR.version`)を出す
- `feed-reader.js` 先頭コメントの保存・同期の説明を、このファイルに合わせて書き直す
