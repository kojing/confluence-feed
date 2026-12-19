/*!
 * Confluence Feed Reader  v2.22.0
 * ※ 構成・保存・同期の最新の説明はリポジトリの CLAUDE.md を見ること(このコメントには古い記述が残っている)
 * --------------------------------------------------------------------------
 * TweetDeck 型のマルチタイムライン更新リーダー(Confluence Server / Data Center 向け)
 *
 * ■ 構成
 *   feed-reader.js       … この本体。ページに添付して HTML マクロから読み込む
 *   タイムラインマクロ    … <div class="cfr-mount" data-cfr="board"></div>    + <script src>
 *   グループ設定マクロ    … <div class="cfr-mount" data-cfr="settings"></div> + <script src>
 *
 * ■ 保存先
 *   既読と設定はこのブラウザ(IndexedDB)に保存し、data-sync-page(同期ページのID)の content property で PC 間を合わせる。
 *   同期ページへの通信は遅い(1回数十秒)前提で、表示を待たせず、1つずつ・まとめて・裏で行う。
 *     cfr-meta       … グループの設定 { f:3, s:{ categories, timelines, editorHistory, display, settingsAt, structAt, viewAt } }
 *     cfr-read-0〜f  … 既読をページIDで 16 に振り分けたもの { r:"<既読を詰めた文字列>" }
 *     cfr-last       … 最後に書いた PC と最近の既読の操作 { pc, at, v:{各 property の版}, j:"<既読を詰めた文字列>", js:j が含む操作の始まり }
 *     既読 1件 = "ページID(36進).版(36進).操作時刻(2020年からの秒,36進)" をカンマ区切り(1件 15 文字前後)。
 *     content property は 1つ 32KB まで。1つが 30000 文字を超えるときは、表示されていないページ → 古い記録の順に落とす。
 *     保存のたびに、意味のなくなった記録(表示期間を14日以上過ぎて表示されていないページの既読、
 *     7日以上前の「未読に戻した」記録、120日より前の記録)を消し、中身が変わった property だけを書き込む。
 *     別のタブ・PC と版がぶつかったら(409)その property を読み直して合わせ、書き直す。
 *     既読は操作の新しい方、グループの設定は後から変更した方を残す。
 *     ほかの PC の変更は、開いたとき・画面に戻ったとき(30秒以上たっていれば)に読み直す。
 *   付けない場合は、各自のブラウザ(IndexedDB の cfr-cache / state)に同じ詰め方で保存する。
 *   同じブラウザの別のタブで保存されたら BroadcastChannel で知らせ合い、すぐ読み直す。
 *
 *   状態(メモリ上)は次の形:
 *   value : {
 *     categories: [{ id, name, collapsed:bool }],            … 大カテゴリ(タイムラインの行)
 *     timelines : [{ id, name, categoryId, spaces:[], editors:[], editorMode:"period"|"last",
 *                    labels:[], labelMatch:"any"|"all", color:<バーの色キー>|null, unreadOnly:bool,
 *                    view:"unread"|"new"|"updated"|"all"(列の表示。unreadOnly は view !== "all" と同じ),
 *                    includeComments:bool,                   … コメントの更新も含めるか
 *                    editorNames:{ "<ID>": "<表示名>" } }],  … 検索で選んだ編集者の表示名(画面表示用の控え)
 *     read      : { "<pageId>": { v:<既読時のバージョン(0 は未読に戻した記録)>, t:<操作時刻ms> } },
 *     editorHistory: [{ username, displayName }]                … グループに追加したことがある編集者(設定画面の候補)
 *     display   : { height, width, limit, max, theme, unreadColor, updatedColor }  … 高さ・横幅(px)、取得件数・上限、テーマ、未読・更新の色。null は既定値
 *   }
 *
 * ■ 大カテゴリ
 *   タイムラインは大カテゴリに所属させられ、タイムラインマクロではカテゴリごとに行を分けて表示する。
 *   カテゴリ未設定のタイムラインは最後の「未分類」行にまとまる(カテゴリが無ければ見出しなしの1行)。
 *
 * ■ グループ(タイムライン)の絞り方
 *   spaces と editors の組み合わせで3種類を表現する
 *     spaces のみ          … スペースの全更新
 *     spaces + editors     … スペース内の特定編集者
 *     editors のみ          … スペースを跨いだ特定編集者
 *   さらに labels(ページのラベル)で絞り込める。labelMatch="any" はどれか1つ、"all" はすべて付いているページ
 *
 * ■ 既読
 *   pageId 単位。どのタイムラインから開いても全タイムライン共通で既読。
 *   既読時のバージョン < 現在のバージョン なら「更新あり」として未読に戻る。
 *
 * ■ マクロの data 属性(すべて任意)
 *   data-cfr            "board" | "settings"
 *   data-profile        設定と既読の保存単位(既定 default)。別の組み合わせを持ちたいときだけ指定する
 *   data-days           取得する日数(既定 30)
 *   data-limit / data-max  1回の取得件数・1グループの上限の既定値(既定 50 / 500)。設定画面の値が優先
 *   data-concurrency    同時に取得するタイムライン数(既定 3)
 *   data-height         グループ(列)の高さ px の既定値(書かなければ画面の高さに合わせる)。グループ設定マクロの表示設定で一律に変更できる
 *   data-cfr-theme      "light"(既定) | "dark" | "auto"
 *   data-fonts          "google"(既定: Google Fonts を読み込む) | "off"(端末のフォントだけを使う)
 *   data-favicon        "on"(既定: ページのタブのアイコンを Feed Reader のものにし、未読があれば点を付ける) | "off"
 *                       auto: Confluence のカラーモード(html[data-color-mode])があればそれに、無ければOSの設定に合わせる
 *
 * ■ 読み込み
 *   マクロはまず枠だけを描画し、データの取得はページ表示が落ち着いてから(requestIdleCallback)始める。
 *   各タイムラインは並列数を絞ったキューで非同期に取得し、列ごとに「待機中/取得中」を表示する。
 *   折りたたまれたカテゴリのタイムラインは後回しにする。
 *   マクロの <script> には async を付け、ページ本体の表示を止めないようにする。
 *
 * ■ デモ / テスト
 *   window.CFR_SOURCE にデータソースを入れてから読み込むと、Confluence API の代わりに使う。
 */
(function () {
  "use strict";

  if (window.CFR && window.CFR.__loaded) { window.CFR.scan(); return; }

  const CFR = window.CFR = window.CFR || {};
  CFR.__loaded = true;
  CFR.version = "2.22.0";

  const DEFAULTS = { days: 30, limit: 50, max: 500, concurrency: 3, height: 640, pruneDays: 120 };

  // グループ(列)の高さ。null はマクロの data-height(既定 640px)を使う
  const HEIGHTS = [null, 320, 480, 640, 800, 1000];
  const MIN_H = 200, MAX_H = 2000;
  const clampH = v => Math.min(MAX_H, Math.max(MIN_H, Math.round(v)));
  const heightLabel = (h) => h ? `${h}px` : "画面に合わせる(既定)";
  // グループ(列)の横幅。null は既定の 300px
  const WIDTHS = [null, 240, 280, 340, 400, 480];
  const MIN_W = 200, MAX_W = 800, DEFAULT_W = 300;
  const clampW = v => Math.min(MAX_W, Math.max(MIN_W, Math.round(v)));
  const widthLabel = w => w ? `${w}px` : `既定(${DEFAULT_W}px)`;
  // 取得の設定。null はマクロの属性(なければ既定 50 件 / 500 件)
  const LIMITS = [null, 25, 100, 200];
  const MIN_L = 10, MAX_L = 200;
  const clampL = v => Math.min(MAX_L, Math.max(MIN_L, Math.round(v)));
  const MAXES = [null, 200, 1000, 2000];
  const MIN_M = 50, MAX_M = 5000;
  const clampM = v => Math.min(MAX_M, Math.max(MIN_M, Math.round(v)));
  const THEME_LABEL = { light: "ライト", dark: "ダーク", auto: "システムに合わせる" };
  const countLabel = (v, fallback) => v ? `${v}件` : `既定(${fallback}件)`;
  // 未読・更新の色(null は既定の色)
  const validHex = v => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) ? v.toLowerCase() : null;
  const DEFAULT_COLORS = { unreadColor: "#f07b1a", updatedColor: "#7b4dff" };
  const COLOR_PRESETS = ["#f07b1a", "#e5484d", "#d4a10f", "#12a16b", "#11998a", "#2f6bff", "#7b4dff", "#d6458f"];
  // 指定色から、カード背景用の淡い色を作る(テーマの背景色と混ぜるのでダークでも馴染む)
  // ---- ファビコン(マクロを置いたページのタブのアイコン) ----
  // 青の角丸に、TweetDeck 風の3本の列。未読があれば右上に点(新規の未読があれば未読の色、更新だけなら更新の色)
  const FAVICON_DEF = { unread: "#DD7A00", updated: "#6A4BD8" };
  function faviconSvg(dot) {
    const cols = `<rect x="6" y="8" width="5.5" height="17" rx="1.6" fill="#fff"/><rect x="13.25" y="8" width="5.5" height="12" rx="1.6" fill="#fff" fill-opacity=".85"/><rect x="20.5" y="8" width="5.5" height="15" rx="1.6" fill="#fff" fill-opacity=".7"/>`;
    const mark = dot ? `<circle cx="26" cy="6" r="5.5" fill="${dot}" stroke="#fff" stroke-width="2"/>` : "";
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="1" y="2" width="30" height="29" rx="7" fill="#2457D6"/>${cols}${mark}</svg>`;
  }
  let faviconKey = null;
  function setFavicon(dot) {
    const key = dot || "none";
    if (key === faviconKey) return;
    faviconKey = key;
    try {
      const href = "data:image/svg+xml," + encodeURIComponent(faviconSvg(dot));
      let link = document.getElementById("cfr-favicon");
      if (!link) {
        // Confluence のアイコンを外して、こちらを付ける(ブラウザは最後のものより確実にこちらを使う)
        document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"]').forEach(l => { l.setAttribute("data-cfr-was", l.rel); l.rel = "cfr-off-icon"; });
        link = document.createElement("link");
        link.id = "cfr-favicon"; link.rel = "icon"; link.type = "image/svg+xml";
        document.head.appendChild(link);
      }
      link.href = href;
    } catch (e) { /* 付けられなくても動く */ }
  }

  function applyStateColors(root, display) {
    if (root.__cfrTheme) root.__cfrTheme.set(display.theme);
    const set = (name, c) => {
      if (c) {
        root.style.setProperty(`--${name}`, c);
        root.style.setProperty(`--${name}-soft`, `color-mix(in srgb, ${c} 13%, var(--bg))`);
      } else {
        root.style.removeProperty(`--${name}`);
        root.style.removeProperty(`--${name}-soft`);
      }
    };
    set("unread", display.unreadColor);
    set("updated", display.updatedColor);
  }

  // グループのバーの色(ライト/ダーク両方で読める中間の明るさ)
  const BAR_COLORS = [
    { key: "blue", label: "青", c: "#3B6FE0" }, { key: "teal", label: "青緑", c: "#11998A" },
    { key: "green", label: "緑", c: "#2E9E5B" }, { key: "yellow", label: "黄", c: "#D4A10F" },
    { key: "orange", label: "橙", c: "#E5732A" }, { key: "red", label: "赤", c: "#D9443A" },
    { key: "pink", label: "桃", c: "#D6458F" }, { key: "purple", label: "紫", c: "#8A55D6" },
    { key: "gray", label: "灰", c: "#7A8597" }
  ];
  const barColor = key => { const x = BAR_COLORS.find(b => b.key === key); return x ? x.c : ""; };
  // 再読み込みアイコン
  const REFRESH_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 2.8v2.6h-2.6"/></svg>';
  // カードの種類アイコン(ページ / コメント)
  const PAGE_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M4 1.75h5.5L12.5 4.75v9.5H4z"/><path d="M9.5 1.75v3h3"/><path d="M6 8h4.5M6 10.5h4.5" stroke-linecap="round"/></svg>';
  const COMMENT_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M2.25 3.25h11.5v7.5H7.5L4.5 13.5v-2.75H2.25z"/></svg>';
  // チェック(既読)アイコン
  const SEARCH_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.25"/><path d="M10.2 10.2l3.3 3.3"/></svg>';
  const CHECK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';

  const idle = fn => (window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 1200 }) : setTimeout(fn, 30));
  const cssId = v => (window.CSS && CSS.escape) ? CSS.escape(v) : String(v).replace(/["\\]/g, "\\$&");

  // ==========================================================================
  // utils
  // ==========================================================================
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cqlStr = s => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  const sinceDate = days => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const uid = () => "t" + Math.random().toString(36).slice(2, 9);
  const splitList = s => String(s || "").split(/[,、\s]+/).map(x => x.trim()).filter(Boolean);
  const uniq = arr => Array.from(new Set(arr));


  // ==========================================================================
  // 変更点(版の本文の差分)。AI は使わず、本文を文・表の行・画像に分けて比べる
  // ==========================================================================
  const DIFF = {
    // ストレージ形式(XHTML)を、見出しの道筋つきの単位(文・見出し・表の行・画像・コード)に分ける
    units(html) {
      const src = String(html || "")
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, t) => esc(t))   // リンクの文字やコードは CDATA の中にある
        .replace(/<br\s*\/?>/gi, "\n");
      const doc = new DOMParser().parseFromString(`<div id="r">${src}</div>`, "text/html");
      const root = doc.getElementById("r");
      // マクロの設定値やタスクの状態は本文ではない
      ["ac:parameter", "ac:task-id", "ac:task-status", "ac:placeholder"].forEach(t => Array.from(root.getElementsByTagName(t)).forEach(n => n.remove()));
      const out = [], heads = [];
      const clean = t => String(t || "").replace(/[\u00a0\s]+/g, " ").trim();
      const push = (k, t) => { t = clean(t); if (t) out.push({ k, t, path: heads.filter(Boolean) }); };
      const pushText = t => DIFF.sentences(t).forEach(x => push("text", x));
      const imgName = n => { const a = n.getElementsByTagName("ri:attachment")[0], u = n.getElementsByTagName("ri:url")[0]; return (a && a.getAttribute("ri:filename")) || (u && u.getAttribute("ri:value")) || "画像"; };
      const own = n => { const c = n.cloneNode(true); Array.from(c.querySelectorAll("ul,ol")).forEach(x => x.remove()); Array.from(c.getElementsByTagName("ac:task-list")).forEach(x => x.remove()); return c.textContent; };
      const hasBlock = n => Array.from(n.children).some(c => /^(p|div|ul|ol|table|h[1-6]|pre|blockquote|ac:structured-macro|ac:layout|ac:layout-section|ac:layout-cell|ac:rich-text-body|ac:task-list)$/i.test(c.tagName));
      const walk = node => {
        Array.from(node.children).forEach(c => {
          const tag = c.tagName.toLowerCase();
          const hm = /^h([1-6])$/.exec(tag);
          if (hm) {
            const lv = +hm[1];
            heads.length = lv - 1; heads[lv - 1] = clean(c.textContent);
            for (let i = 0; i < lv - 1; i++) if (heads[i] === undefined) heads[i] = "";
            push("h", c.textContent);
            return;
          }
          if (tag === "table") {
            Array.from(c.querySelectorAll("tr")).forEach(tr => {
              if (tr.closest("table") !== c) return;   // 入れ子の表は外側の行に含める
              const cells = Array.from(tr.children).map(td => clean(td.textContent));
              while (cells.length > 1 && !cells[cells.length - 1]) cells.pop();   // 後ろの空のセルは出さない
              push("row", cells.join(" | "));
            });
            return;
          }
          if (tag === "ac:image") { push("img", imgName(c)); return; }
          if (tag === "ac:structured-macro") {
            const name = (c.getAttribute("ac:name") || "").toLowerCase();
            if (name === "code" || name === "noformat") {
              const b = c.getElementsByTagName("ac:plain-text-body")[0];
              String(b ? b.textContent : "").split(/\n/).forEach(l => push("code", l));
              return;
            }
            if (/^(toc|children|recently-updated|pagetree|contentbylabel|livesearch|anchor)$/.test(name)) return;   // 中身が自動で変わるマクロ
            walk(c); return;
          }
          if (tag === "li" || tag === "ac:task") {
            pushText(own(c));
            Array.from(c.getElementsByTagName("ac:image")).forEach(i => push("img", imgName(i)));
            walk(c); return;
          }
          if (tag === "ul" || tag === "ol" || tag === "ac:task-list") { walk(c); return; }
          if (tag === "ac:task-body") return;   // ac:task で読んだ
          if ((tag === "p" || tag === "pre" || tag === "blockquote" || !hasBlock(c)) && tag !== "ac:rich-text-body" && tag !== "div") {
            pushText(c.textContent);
            Array.from(c.getElementsByTagName("ac:image")).forEach(i => push("img", imgName(i)));
            return;
          }
          walk(c);
        });
      };
      walk(root);
      return out;
    },
    // 文に分ける(。!?と改行の後ろ)
    sentences(t) {
      return String(t || "").split(/\n+/).flatMap(line => line.replace(/([。！？!?])\s*/g, "$1\u0000").split("\u0000")).map(x => x.trim()).filter(Boolean);
    },
    key: u => u.k + "\u0001" + u.t.normalize("NFKC").replace(/\s+/g, " "),
    // 2つの列の差(同じもの・消えたもの・増えたもの)。共通の頭と尻を除いてから LCS
    seq(a, b, eq) {
      eq = eq || ((x, y) => x === y);
      let s = 0;
      while (s < a.length && s < b.length && eq(a[s], b[s])) s++;
      let ea = a.length, eb = b.length;
      while (ea > s && eb > s && eq(a[ea - 1], b[eb - 1])) { ea--; eb--; }
      const ops = [];
      for (let i = 0; i < s; i++) ops.push({ op: "=", a: i, b: i });
      const n = ea - s, m = eb - s;
      if (n && m && n * m <= 4e6) {
        const W = m + 1, L = new Int32Array((n + 1) * W);
        for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
          L[i * W + j] = eq(a[s + i], b[s + j]) ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
        let i = 0, j = 0;
        while (i < n && j < m) {
          if (eq(a[s + i], b[s + j])) { ops.push({ op: "=", a: s + i, b: s + j }); i++; j++; }
          else if (L[(i + 1) * W + j] >= L[i * W + j + 1]) { ops.push({ op: "-", a: s + i }); i++; }
          else { ops.push({ op: "+", b: s + j }); j++; }
        }
        for (; i < n; i++) ops.push({ op: "-", a: s + i });
        for (; j < m; j++) ops.push({ op: "+", b: s + j });
      } else {
        for (let i = 0; i < n; i++) ops.push({ op: "-", a: s + i });
        for (let j = 0; j < m; j++) ops.push({ op: "+", b: s + j });
      }
      for (let i = ea, j = eb; i < a.length; i++, j++) ops.push({ op: "=", a: i, b: j });
      return ops;
    },
    // 文の中の差は「語」の単位で(数字や英単語は丸ごと、日本語は1文字ずつ)
    tokens: t => String(t).match(/[A-Za-z0-9_.,%+\-]+|\s+|[\s\S]/gu) || [],
    inline(a, b) {
      const ta = DIFF.tokens(a), tb = DIFF.tokens(b);
      if (ta.length * tb.length > 90000) return [{ t: "-", s: a }, { t: "+", s: b }];
      const segs = [];
      const add = (t, s) => { const l = segs[segs.length - 1]; if (l && l.t === t) l.s += s; else segs.push({ t, s }); };
      DIFF.seq(ta, tb).forEach(o => o.op === "=" ? add("=", ta[o.a]) : o.op === "-" ? add("-", ta[o.a]) : add("+", tb[o.b]));
      return segs;
    },
    similar(a, b) {
      const bg = t => { const s = t.normalize("NFKC"), m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
      if (a.length < 3 || b.length < 3) return a === b ? 1 : 0;
      const A = bg(a), B = bg(b);
      let hit = 0, na = 0, nb = 0;
      A.forEach((v, g) => { na += v; hit += Math.min(v, B.get(g) || 0); });
      B.forEach(v => { nb += v; });
      return (2 * hit) / (na + nb || 1);
    },
    // 2つの版の本文の変更点。[{ path:[見出し], items:[{ type:"mod"|"del"|"add", k, old, now, segs, split }] }]
    compare(oldHtml, newHtml) {
      const A = oldHtml == null ? [] : DIFF.units(oldHtml), B = DIFF.units(newHtml);
      const ka = A.map(DIFF.key), kb = B.map(DIFF.key);
      const ops = DIFF.seq(ka, kb);
      const changes = [];
      let run = [];
      const flush = () => {
        if (!run.length) return;
        const dels = run.filter(o => o.op === "-"), ins = run.filter(o => o.op === "+");
        const used = new Set(), pairOf = new Map();
        // 同じ場所で1文消えて1文増えたなら、書き換えとみなす
        if (dels.length === 1 && ins.length === 1 && A[dels[0].a].k === B[ins[0].b].k) { used.add(0); pairOf.set(0, dels[0]); }
        else dels.forEach(d => {
          let best = -1, bs = 0.45;
          ins.forEach((x, j) => { if (used.has(j) || A[d.a].k !== B[x.b].k) return; const sc = DIFF.similar(A[d.a].t, B[x.b].t); if (sc > bs) { bs = sc; best = j; } });
          if (best >= 0) { used.add(best); pairOf.set(best, d); }
        });
        dels.forEach(d => { if (![...pairOf.values()].includes(d)) changes.push({ type: "del", k: A[d.a].k, old: A[d.a].t, path: A[d.a].path }); });
        ins.forEach((x, j) => {
          const u = B[x.b], d = pairOf.get(j);
          if (!d) { changes.push({ type: "add", k: u.k, now: u.t, path: u.path }); return; }
          const segs = DIFF.inline(A[d.a].t, u.t);
          const same = segs.filter(s => s.t === "=").reduce((n, s) => n + s.s.length, 0);
          // ほとんど書き換わった文は、消えた文と増えた文の2行で見せる
          changes.push({ type: "mod", k: u.k, old: A[d.a].t, now: u.t, segs, split: same / Math.max(A[d.a].t.length, u.t.length) < 0.35, path: u.path });
        });
        run = [];
      };
      ops.forEach(o => { if (o.op === "=") flush(); else run.push(o); });
      flush();
      // 同じ見出しの下の変更をまとめる
      const groups = [];
      changes.forEach(c => {
        const p = c.path.join(" > "), g = groups[groups.length - 1];
        if (g && g.key === p) g.items.push(c); else groups.push({ key: p, path: c.path, items: [c] });
      });
      return { groups, count: changes.length, added: oldHtml == null };
    }
  };
  CFR.diff = DIFF;   // 検証用

  function relTime(iso) {
    const diff = (Date.now() - new Date(iso).getTime()) / 1000;
    if (diff < 60) return "たった今";
    if (diff < 3600) return Math.floor(diff / 60) + "分前";
    if (diff < 86400) return Math.floor(diff / 3600) + "時間前";
    if (diff < 86400 * 30) return Math.floor(diff / 86400) + "日前";
    return new Date(iso).toLocaleDateString("ja-JP");
  }

  function kindOf(tl) {
    const s = (tl.spaces || []).length, e = (tl.editors || []).length, l = (tl.labels || []).length;
    const parts = [];
    if (s) parts.push("スペース");
    if (e) parts.push(s ? "編集者" : "編集者(横断)");
    if (l) parts.push("ラベル");
    const key = (s && e) ? "se" : s ? "s" : e ? "e" : l ? "l" : "all";
    return { key, label: parts.length ? parts.join(" × ") : "全体" };
  }

  function labelText(tl) {
    const ls = tl.labels || [];
    if (!ls.length) return "";
    return ls.map(x => "#" + x).join(tl.labelMatch === "all" ? " & " : " ");
  }

  function describe(tl, nameOf) {
    const sp = (tl.spaces || []).length ? tl.spaces.join(", ") : "全スペース";
    const ed = (tl.editors || []).length ? tl.editors.map(u => nameOf ? nameOf(u) : u).join(", ") : "全員";
    const lb = labelText(tl);
    return `${sp} / ${ed}${lb ? " / " + lb : ""}${tl.includeComments ? " / コメント含む" : ""}`;
  }

  // リンクの URL は http(s) と、/ で始まる Confluence 内のパスだけを許す(javascript: などを通さない)
  function safeUrl(u) {
    const t = String(u || "").trim();
    if (!t) return "";
    if (/^https?:\/\//i.test(t) || (t[0] === "/" && t[1] !== "/")) return t;
    return "";
  }
  const PEN_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.8 2.7l2.5 2.5L6 12.5l-3.2.7.7-3.2z"/></svg>`;
  const LINK_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 9.5l3-3"/><path d="M7.2 4.6l1.1-1.1a2.8 2.8 0 0 1 4 4l-1.1 1.1"/><path d="M8.8 11.4l-1.1 1.1a2.8 2.8 0 0 1-4-4l1.1-1.1"/></svg>`;
  function normalizeLinks(list) {
    return (Array.isArray(list) ? list : []).map(l => l && ({
      id: String(l.id || ("l" + Math.random().toString(36).slice(2, 9))),
      text: String(l.text || "").slice(0, 60),
      url: safeUrl(l.url)
    })).filter(l => l && l.url).slice(0, LINKS_MAX);
  }
  const LINKS_MAX = 30;

  function normalizeState(v) {
    const s = (v && typeof v === "object") ? v : {};
    const timelines = Array.isArray(s.timelines) ? s.timelines : (Array.isArray(s.feeds) ? migrateFeeds(s.feeds) : []);
    const categories = (Array.isArray(s.categories) ? s.categories : []).map(c => ({
      id: c.id || ("c" + Math.random().toString(36).slice(2, 9)), name: c.name || "カテゴリ", collapsed: !!c.collapsed
    }));
    const catIds = new Set(categories.map(c => c.id));
    return {
      categories,
      timelines: timelines.map(t => ({
        id: t.id || uid(), name: t.name || "タイムライン",
        categoryId: catIds.has(t.categoryId) ? t.categoryId : null,
        spaces: Array.isArray(t.spaces) ? t.spaces : [], editors: Array.isArray(t.editors) ? t.editors : [],
        labels: Array.isArray(t.labels) ? t.labels : [], labelMatch: t.labelMatch === "all" ? "all" : "any",
        color: BAR_COLORS.some(b => b.key === t.color) ? t.color : null,
        includeComments: !!t.includeComments,
        editorNames: (t.editorNames && typeof t.editorNames === "object") ? t.editorNames : {},
        // 編集者の判定: period = 期間内にその人が更新したページ(既定) / last = 最後に更新したのがその人のページだけ
        // (以前の match:"last"|"any" は使わない。どちらも period に移す)
        editorMode: t.editorMode === "last" ? "last" : "period", unreadOnly: t.unreadOnly !== false,
        view: ["unread", "new", "updated", "all"].includes(t.view) ? t.view : (t.unreadOnly === false ? "all" : "unread")
      })),
      read: (s.read && typeof s.read === "object") ? s.read : {},
      editorHistory: (Array.isArray(s.editorHistory) ? s.editorHistory : []).filter(e => e && e.username),
      // 検索バーの下に並べるリンク(表示名と URL)
      links: normalizeLinks(s.links),
      // 重要な更新者: この人が更新したページのカードに「優先度：高」を付ける
      important: (Array.isArray(s.important) ? s.important : []).filter(e => e && e.username).map(e => ({ username: String(e.username), displayName: String(e.displayName || "") })).slice(0, 100),
      // グループに設定したことがあるスペース(グループ編集の候補に出す)
      spaceHistory: (Array.isArray(s.spaceHistory) ? s.spaceHistory : []).filter(x => x && x.key).map(x => ({ key: String(x.key), name: String(x.name || "") })).slice(-200),
      settingsAt: typeof s.settingsAt === "number" ? s.settingsAt : 0,
      // グループの構成(カテゴリ・グループの条件)と、見え方(表示設定・列の表示・カテゴリの開閉)を別々の時刻で合わせる
      structAt: typeof s.structAt === "number" ? s.structAt : (typeof s.settingsAt === "number" ? s.settingsAt : 0),
      viewAt: typeof s.viewAt === "number" ? s.viewAt : (typeof s.settingsAt === "number" ? s.settingsAt : 0),
      display: {
        height: (s.display && typeof s.display.height === "number") ? clampH(s.display.height) : null,
        width: (s.display && typeof s.display.width === "number") ? clampW(s.display.width) : null,
        limit: (s.display && typeof s.display.limit === "number") ? clampL(s.display.limit) : null,
        theme: (s.display && ["light", "dark", "auto"].includes(s.display.theme)) ? s.display.theme : null,
        hideEmpty: !!(s.display && s.display.hideEmpty),
        cardDiff: (s.display && s.display.cardDiff === false) ? false : null,   // 更新のカードに変更点を出すか(null = 出す)
        openIn: (s.display && s.display.openIn === "tab") ? "tab" : null,
        max: (s.display && typeof s.display.max === "number") ? clampM(s.display.max) : null,
        unreadColor: validHex(s.display && s.display.unreadColor),
        updatedColor: validHex(s.display && s.display.updatedColor)
      }
    };
  }

  // カテゴリ順にタイムラインをまとめる。未分類は最後の行(カテゴリが1つもなければ見出しなしの1行)
  function rowsOf(state) {
    const rows = state.categories.map(c => ({ cat: c, tls: state.timelines.filter(t => t.categoryId === c.id) }));
    const loose = state.timelines.filter(t => !t.categoryId);
    if (loose.length || !rows.length) rows.push({ cat: null, tls: loose });
    return rows;
  }

  // 旧 feed-reader(feeds 形式)からの移行
  function migrateFeeds(feeds) {
    return feeds.map(f => ({
      id: f.id, name: f.name,
      spaces: f.type === "editor" ? (f.spaces || []) : (f.space ? [f.space] : []),
      editors: f.editors || []
    }));
  }

  // 既読の記録を合わせる(同じページは操作が新しい方を残す)。v:0 は「未読に戻した」記録
  function mergeRead(a, b) {
    const out = Object.assign({}, a);
    Object.keys(b || {}).forEach(k => {
      const x = out[k], y = b[k];
      if (!x || (y.t || 0) > (x.t || 0) || ((y.t || 0) === (x.t || 0) && (y.v || 0) > (x.v || 0))) out[k] = y;
    });
    return out;
  }

  // ==========================================================================
  // data source: Confluence Server / DC REST API
  // ==========================================================================
  function ConfluenceSource(opts) {
    const base = (window.AJS && typeof AJS.contextPath === "function") ? AJS.contextPath() : "";

    // o.timeout(ms)を付けると、それより長い通信は打ち切る(AbortError)
    async function api(path, o) {
      const req = Object.assign({ credentials: "same-origin" }, o || {});
      delete req.timeout;
      req.headers = Object.assign({ "Accept": "application/json", "X-Atlassian-Token": "no-check" }, (o && o.headers) || {});
      let timer = null;
      if (o && o.timeout && typeof AbortController === "function") {
        const ac = new AbortController();
        req.signal = ac.signal;
        timer = setTimeout(() => ac.abort(), o.timeout);
      }
      let res;
      try { res = await fetch(base + path, req); }
      finally { if (timer) clearTimeout(timer); }
      if (!res.ok) {
        const err = new Error(res.status === 404 ? "見つかりません (404)" : res.status === 403 ? "権限がありません (403)" : `${res.status} ${res.statusText}`);
        err.status = res.status;
        throw err;
      }
      return res.status === 204 ? null : res.json();
    }

    function buildCQL(tl, days, type) {
      const parts = [`type = ${type || "page"}`, `lastmodified >= "${sinceDate(days)}"`];
      if (tl.spaces && tl.spaces.length) parts.push(`space in (${tl.spaces.map(cqlStr).join(",")})`);
      if (tl.editors && tl.editors.length) parts.push(`contributor in (${tl.editors.map(cqlStr).join(",")})`);
      // コメントにはラベルが付かないので、ラベル条件はページにだけ CQL で掛け、コメントは親ページのラベルで後から絞る
      if (type !== "comment" && tl.labels && tl.labels.length) {
        if (tl.labelMatch === "all") tl.labels.forEach(l => parts.push(`label = ${cqlStr(l)}`));
        else parts.push(`label in (${tl.labels.map(cqlStr).join(",")})`);
      }
      return parts.join(" AND ") + " order by lastmodified desc";
    }

    function toPage(r, linkBase) {
      const by = (r.version && r.version.by) || {};
      return {
        id: String(r.id), title: r.title,
        spaceKey: r.space ? r.space.key : "", spaceName: r.space ? r.space.name : "",
        version: r.version ? r.version.number : 1,
        updatedAt: r.version ? r.version.when : new Date().toISOString(),
        editor: { username: by.username || by.userKey || "", displayName: by.displayName || by.username || "不明" },
        labels: ((r.metadata && r.metadata.labels && r.metadata.labels.results) || []).map(l => l.name),
        url: (r._links && r._links.webui) ? linkBase + r._links.webui : `${location.origin}${base}/pages/viewpage.action?pageId=${r.id}`
      };
    }

    // コメントを1件のカードにする。タイトルは親ページ、本文の先頭を抜粋として持つ
    function toComment(r, linkBase) {
      const p = toPage(r, linkBase);
      const c = r.container || {};
      const text = ((r.body && r.body.storage && r.body.storage.value) || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
      return Object.assign(p, {
        kind: "comment",
        title: c.title || String(r.title || "").replace(/^Re:\s*/, ""),
        pageId: c.id ? String(c.id) : "",
        pageLabels: ((c.metadata && c.metadata.labels && c.metadata.labels.results) || []).map(l => l.name),
        excerpt: text.length > 90 ? text.slice(0, 90) + "…" : text
      });
    }

    // CQL の結果を期間内が尽きるまでページ送りで集める
    async function collect(cql, expand, map, o, onBatch) {
      const all = [];
      let start = 0, truncated = false;
      for (;;) {
        const d = await api(`/rest/api/content/search?cql=${encodeURIComponent(cql)}&start=${start}&limit=${o.pageSize}&expand=${expand}`);
        const linkBase = (d._links && d._links.base) || (location.origin + base);
        const got = (d.results || []).map(r => map(r, linkBase));
        all.push.apply(all, got);
        start += got.length;
        onBatch(got.length);
        const hasNext = !!(d._links && d._links.next);
        // サーバー側で limit が切り詰められても next があれば続ける
        if (!got.length || (!hasNext && got.length < o.pageSize)) break;
        // 差分取得: 新しい順に並ぶので、前回取得した時刻より古いものが出てきたら、その先は取得済み
        if (o.since && timeOf(got[got.length - 1]) < o.since) break;
        if (all.length >= o.maxTotal) { truncated = true; break; }
      }
      return { items: all, truncated };
    }

    let recentPromise = null;
    function recent(days) {
      if (!recentPromise) recentPromise = search(`type = page AND lastmodified >= "${sinceDate(days)}" order by lastmodified desc`, 200);
      return recentPromise;
    }

    // ---- 期間内にその人が更新したか(版の履歴で確かめる) ----
    // 結果は「ページID:版」ごとに覚える(版が変わらなければ答えも変わらない)
    const histMemo = new Map();
    let historyOff = false;
    const userOf = by => (by && (by.username || by.userKey)) || "";
    // 版の履歴の通信は、全グループ合わせて同時に2本まで(取得の3本と合わせても、ブラウザの同時接続を使い切らない)
    let histActive = 0;
    const histWait = [];
    // front: 見ている画面のための読み込み(変更点の本文)は、裏の履歴の確認より先に通す
    async function histSlot(fn, front) {
      if (histActive >= 2) await new Promise(r => front ? histWait.unshift(r) : histWait.push(r));
      histActive++;
      try { return await fn(); }
      finally { histActive--; const n = histWait.shift(); if (n) n(); }
    }
    const versionsPage = (id, start) => histSlot(() => versionsPage0(id, start));
    async function versionsPage0(id, start) {
      try { return await api(`/rest/experimental/content/${id}/version?start=${start}&limit=50`); }
      catch (e) {
        if (e.status !== 404) throw e;
        return api(`/rest/api/content/${id}/version?start=${start}&limit=50`);   // 新しい版の REST
      }
    }
    // 期間内で最も新しい「指定した人の版」を返す。なければ null
    async function editInPeriod(id, set, sinceMs) {
      let start = 0;
      for (let round = 0; round < 10; round++) {
        const d = await versionsPage(id, start);
        const rows = d.results || [];
        if (!rows.length) return null;
        const desc = rows.length < 2 || rows[0].number > rows[rows.length - 1].number;
        const hit = rows.slice().sort((a, b) => b.number - a.number)
          .find(v => set.has(userOf(v.by)) && new Date(v.when).getTime() >= sinceMs);
        if (hit) return { username: userOf(hit.by), displayName: hit.by.displayName || userOf(hit.by), at: hit.when };
        // 新しい順に並んでいて、期間より前の版まで来たら、その先は見なくてよい
        if (desc && new Date(rows[rows.length - 1].when).getTime() < sinceMs) return null;
        if (!(d._links && d._links.next) && rows.length < 50) return null;
        start += rows.length;
      }
      return null;
    }
    // known: 前回までの答え(ページID -> { version, by|null })。checked: 今回使った答えを入れて返す
    async function markPeriodEdits(pages, set, sinceMs, known, checked) {
      const need = [];
      const sk = Array.from(set).sort().join(",") + "|";   // 答えは指定した人の組み合わせごと
      const keyOf = p => sk + p.id + ":" + p.version;
      pages.forEach(p => {
        if (set.has(p.editor.username)) return;               // 最後に更新した人が一致(履歴は見なくてよい)
        const k = keyOf(p);
        const prev = known && known.get(p.id);
        if (!histMemo.has(k) && prev && prev.version === p.version) histMemo.set(k, prev.by || null);   // 控えにある答えを使う
        if (histMemo.has(k)) {
          const b = histMemo.get(k);
          checked.set(p.id, { version: p.version, by: b });
          if (b && new Date(b.at).getTime() >= sinceMs) p.by = b;
          return;
        }
        need.push(p);
      });
      return historyOff ? [] : need;
    }
    // 1ページの版の履歴を確かめる(取得の列を待たせないよう、ストアが裏で順に呼ぶ)。
    // 戻り値: by(当てはまる)/ null(当てはまらない)/ undefined(確かめられなかった)
    async function checkEdit(p, editors, sinceMs) {
      if (historyOff) return undefined;
      const set = new Set(editors);
      const k = Array.from(set).sort().join(",") + "|" + p.id + ":" + p.version;
      if (histMemo.has(k)) return histMemo.get(k);
      try {
        const b = await editInPeriod(p.id, set, sinceMs);
        histMemo.set(k, b);
        return b;
      } catch (e) {
        // 履歴の API が使えない Confluence では、最後に更新した人だけで絞る
        if (e.status === 404 || e.status === 403 || e.status === 501) { historyOff = true; console.warn("[CFR] 版の履歴を読めないため、最後に更新した人だけで絞ります", e.message); }
        return undefined;
      }
    }

    // ---- 変更点のための本文 ----
    // version を省くと今の版。古い版は status=historical で読み、だめなら experimental の版 API で読む
    async function getBody0(id, version) {
      const cur = version == null;
      try {
        const d = await api(`/rest/api/content/${id}?expand=body.storage,version${cur ? "" : `&status=historical&version=${version}`}`);
        return { html: (d.body && d.body.storage && d.body.storage.value) || "", version: d.version ? d.version.number : version, message: (d.version && d.version.message) || "" };
      } catch (e) {
        if (cur || ![400, 404, 501].includes(e.status)) throw e;
        const d = await api(`/rest/experimental/content/${id}/version/${version}?expand=content.body.storage`);
        const c = d.content || {};
        return { html: (c.body && c.body.storage && c.body.storage.value) || "", version, message: d.message || "" };
      }
    }
    // from より後ろ〜to までの版に付いた「変更内容」のメモ(新しい順)
    async function versionNotes(id, from, to) {
      try {
        const d = await histSlot(() => versionsPage0(id, 0), true);
        return (d.results || []).filter(v => v.number > (from || 0) && v.number <= to && v.message && String(v.message).trim())
          .sort((a, b) => b.number - a.number).map(v => ({ number: v.number, message: String(v.message).trim(), by: v.by ? (v.by.displayName || userOf(v.by)) : "" }));
      } catch (e) { return []; }
    }

    async function search(cql, limit) {
      const d = await api(`/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=${limit}&expand=space,version,metadata.labels`);
      const linkBase = (d._links && d._links.base) || (location.origin + base);
      return (d.results || []).map(r => toPage(r, linkBase));
    }

    return {
      demo: false,
      get historyOff() { return historyOff; },
      checkEdit,
      getBody: (id, version) => histSlot(() => getBody0(id, version), true),   // 履歴と同じく同時2本まで
      versionNotes,
      async getUser() {
        const d = await api("/rest/api/user/current");
        return { username: d.username, displayName: d.displayName || d.username };
      },
      // ページの content property をまとめて読む(一覧に値が含まれない版では、足りない分を2件ずつ並べて読む)
      async listProps(pageId, o) {
        const to = o && o.timeout ? { timeout: o.timeout } : undefined;
        const d = await api(`/rest/api/content/${pageId}/property?limit=100&expand=version`, to);
        const rows = (d.results || []).map(r => ({ key: r.key, value: r.value, version: r.version ? r.version.number : null }));
        const missing = rows.filter(r => r.value === undefined || r.version == null);
        let next = 0;
        const worker = async () => {
          while (next < missing.length) {
            const r = missing[next++];
            const one = await api(`/rest/api/content/${pageId}/property/${encodeURIComponent(r.key)}`, to);
            r.value = one.value; r.version = one.version ? one.version.number : 1;
          }
        };
        await Promise.all(Array.from({ length: Math.min(2, missing.length) }, worker));
        return rows;
      },
      async getProp(pageId, key, o) {
        try {
          const d = await api(`/rest/api/content/${pageId}/property/${encodeURIComponent(key)}`, o && o.timeout ? { timeout: o.timeout } : undefined);
          return { value: d.value, version: d.version ? d.version.number : 1 };
        } catch (e) { if (e.status === 404) return null; throw e; }
      },
      async deleteProp(pageId, key, o) {
        try { await api(`/rest/api/content/${pageId}/property/${encodeURIComponent(key)}`, { method: "DELETE", timeout: o && o.timeout }); return true; }
        catch (e) { if (e.status === 404) return false; throw e; }
      },
      // version が null なら新しく作る。版がずれていると 409
      async putProp(pageId, key, value, version, o) {
        const headers = { "Content-Type": "application/json" };
        const timeout = o && o.timeout;
        if (version == null) {
          const d = await api(`/rest/api/content/${pageId}/property`, { method: "POST", headers, timeout, body: JSON.stringify({ key, value }) });
          return d.version.number;
        }
        const d = await api(`/rest/api/content/${pageId}/property/${encodeURIComponent(key)}`, { method: "PUT", headers, timeout, body: JSON.stringify({ key, value, version: { number: version + 1 } }) });
        return d.version.number;
      },
      // ページを閉じるときの書き込み(結果は待てない)。送れたら true
      putKeepalive(pageId, key, value, version) {
        try {
          fetch(`${base}/rest/api/content/${pageId}/property/${encodeURIComponent(key)}`, {
            method: "PUT", credentials: "same-origin", keepalive: true,
            headers: { "Content-Type": "application/json", "Accept": "application/json", "X-Atlassian-Token": "no-check" },
            body: JSON.stringify({ key, value, version: { number: version + 1 } })
          }).catch(() => {});
          return true;
        } catch (e) { return false; }
      },
      // グループの条件で更新を取得する。includeComments ならコメントの更新も合わせて返す
      async fetchTimeline(tl, o) {
        const set = (tl.editors && tl.editors.length) ? new Set(tl.editors) : null;
        const period = !!set && tl.editorMode !== "last";
        const byEditor = list => set ? list.filter(p => set.has(p.editor.username) || (period && p.by)) : list;
        const sinceMs = Date.now() - o.days * 86400000;
        const ls = tl.labels || [];
        const byLabel = list => !ls.length ? list : list.filter(c => tl.labelMatch === "all" ? ls.every(l => c.pageLabels.includes(l)) : ls.some(l => c.pageLabels.includes(l)));
        let pages = [], comments = [], fetched = 0, unchecked = [];
        const checked = new Map();
        const report = () => { if (o.onProgress) o.onProgress(byEditor(pages.concat(comments)), { fetched }); };

        const jobs = [
          collect(buildCQL(tl, o.days, "page"), "space,version,metadata.labels", toPage, o, n => { fetched += n; })
            .then(async r => {
              pages = r.items; report();
              // CQL の contributor は過去の編集者も含むので、最後に更新した人が違うページは版の履歴で
              // 「期間内にその人が更新したか」を確かめる
              // 覚えている答えはここで使い、まだ確かめていないページはストアが裏で確かめる(unchecked)
              if (period) { unchecked = await markPeriodEdits(pages, set, sinceMs, o.known, checked); report(); }
              return r;
            })
        ];
        if (tl.includeComments) {
          jobs.push(
            collect(buildCQL(tl, o.days, "comment"), "space,version,container,container.metadata.labels,body.storage", toComment, o, n => { fetched += n; })
              .then(r => { comments = byLabel(r.items); report(); return r; })
          );
        }
        const res = await Promise.all(jobs);
        const items = byEditor(pages.concat(comments)).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
        // 取得したが条件から外れたもの(最終更新者が変わった等)も控えから外せるよう、取得したIDをすべて返す
        const seenIds = [];
        res.forEach(r => r.items.forEach(x => seenIds.push(x.id)));
        return { pages: items, truncated: res.some(r => r.truncated), fetched, seenIds, checked, unchecked };
      },
      // Confluence の全ユーザーから名前・ID で検索する(ユーザーピッカーと同じ検索)
      async searchUsers(q) {
        const pick = list => list.filter(u => u.username).slice(0, 20);
        // 1) CQL のユーザー検索(Confluence 6 以降)
        try {
          const cql = `type = user AND (user.fullname ~ ${cqlStr(q + "*")} OR user ~ ${cqlStr(q)})`;
          const d = await api(`/rest/api/search?cql=${encodeURIComponent(cql)}&limit=20`);
          const list = (d.results || []).map(r => r.user || {}).map(u => ({ username: u.username || u.userKey, displayName: u.displayName || u.username }));
          if (list.length) return pick(list);
        } catch (e) { /* 次の方法で再試行 */ }
        // 2) ユーザーピッカー用の検索 API
        const d2 = await api(`/rest/prototype/1/search/user.json?query=${encodeURIComponent(q)}&max-results=20`);
        return pick((d2.result || []).map(u => ({ username: u.username, displayName: u.title || u.displayName || u.username })));
      },
      // スペースの一覧(検索の候補)。多い Confluence でもページ送りで集める(最大 2000)
      async listSpaces() {
        const out = [];
        for (let start = 0; start < 2000; start += 200) {
          const d = await api(`/rest/api/space?limit=200&start=${start}&type=global`);
          const got = (d.results || []).map(s => ({ key: s.key, name: s.name }));
          out.push.apply(out, got);
          if (got.length < 200 || !(d._links && d._links.next)) break;
        }
        return out;
      },
      // 最近更新されたページから、編集者とラベルの候補を作る(Server/DC には全ユーザー・全ラベル一覧の公開APIがないため)
      async listEditors(o) {
        const pages = await recent(o.days);
        const map = new Map();
        pages.forEach(p => { if (p.editor.username) map.set(p.editor.username, p.editor); });
        return Array.from(map.values());
      },
      async listLabels(o) {
        const pages = await recent(o.days);
        const count = {};
        pages.forEach(p => p.labels.forEach(l => { count[l] = (count[l] || 0) + 1; }));
        return Object.keys(count).sort((a, b) => count[b] - count[a]);
      },
      // 設定と既読はブラウザ(IndexedDB)に保存する。Confluence には書き込まない
    };
  }

  // ==========================================================================
  // store: 同じ data-profile のマクロ同士で状態を共有する
  // ==========================================================================
  // ==========================================================================
  // 取得結果の控え(ブラウザの IndexedDB)
  // 次に開いたときすぐ表示するための控え。消えても全件取得し直すだけで、既読と設定は別に保存している
  // ==========================================================================
  const CACHE = {
    db: "cfr-cache", store: "lists", stateStore: "state",
    overlapMs: 10 * 60000,        // 差分取得は前回の取得開始の10分前から(検索の反映遅れの分を重ねて取る)
    fullEveryMs: 6 * 3600000,     // 前回の全件取得から6時間たったら全件で取り直す
    ttlMs: 7 * 86400000           // 7日開かなかった控えは捨てる
  };
  let dbPromise = null;
  function getDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((res, rej) => {
      let req;
      try { req = window.indexedDB.open(CACHE.db, 2); } catch (e) { rej(e); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CACHE.store)) db.createObjectStore(CACHE.store);
        if (!db.objectStoreNames.contains(CACHE.stateStore)) db.createObjectStore(CACHE.stateStore);
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
      req.onblocked = () => rej(new Error("blocked"));
    }).catch(e => { dbPromise = null; throw e; });
    return dbPromise;
  }
  function idbReq(mode, fn, storeName) {
    const name = storeName || CACHE.store;
    return getDb().then(db => new Promise((res, rej) => {
      const tx = db.transaction(name, mode);
      const r = fn(tx.objectStore(name));
      tx.oncomplete = () => res(r && r.result);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    }));
  }
  const cacheGet = key => idbReq("readonly", st => st.get(key));
  const cachePut = (key, val) => idbReq("readwrite", st => st.put(val, key));
  // 期限切れの控えと、このブラウザで前にログインしていた別ユーザーの控えを消す
  function cacheSweep(prefix, user) {
    return idbReq("readwrite", st => {
      const cur = st.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return;
        const v = c.value || {};
        const k = String(c.key);
        if (Date.now() - (v.savedAt || 0) > CACHE.ttlMs || (k.indexOf(prefix) === 0 && v.user !== user)) c.delete();
        c.continue();
      };
      return null;
    });
  }
  CFR.clearCache = () => idbReq("readwrite", st => st.clear()).catch(() => {});
  CFR.clearState = () => idbReq("readwrite", st => st.clear(), CACHE.stateStore).catch(() => {});

  // ---- 設定と既読の保存(ブラウザ) ----
  // IndexedDB が使えない環境では localStorage、それも使えなければこのページを開いている間だけ保持する
  const memState = {};
  const LS_PREFIX = "cfr-state:";
  async function stateGet(key) {
    try { return await idbReq("readonly", st => st.get(key), CACHE.stateStore); }
    catch (e) {
      try { const v = localStorage.getItem(LS_PREFIX + key); if (v) return JSON.parse(v); } catch (e2) {}
      return memState[key] || null;
    }
  }
  // 読み直し→合わせる→書き込み を1回の処理で行う(別のタブが先に保存していても消さないように)
  async function stateUpdate(key, fn) {
    try {
      const db = await getDb();
      return await new Promise((res, rej) => {
        const tx = db.transaction(CACHE.stateStore, "readwrite");
        const st = tx.objectStore(CACHE.stateStore);
        let out = null;
        const g = st.get(key);
        g.onsuccess = () => { out = fn(g.result || null); st.put(out, key); };
        tx.oncomplete = () => res(out);
        tx.onerror = () => rej(tx.error);
        tx.onabort = () => rej(tx.error);
      });
    } catch (e) {
      try {
        let cur = null;
        try { cur = JSON.parse(localStorage.getItem(LS_PREFIX + key) || "null"); } catch (e2) {}
        const out = fn(cur);
        localStorage.setItem(LS_PREFIX + key, JSON.stringify(out));
        return out;
      } catch (e3) {
        memState[key] = fn(memState[key] || null);
        const err = new Error("このブラウザでは保存できません(プライベートウィンドウや保存の制限)。ページを閉じると既読と設定が消えます");
        err.memOnly = true;
        throw err;
      }
    }
  }
  // グループの条件。条件が変わると別の控えになり、自動で全件取得になる
  const sigOf = (tl, days) => JSON.stringify([
    (tl.spaces || []).slice().sort(), (tl.editors || []).slice().sort(), tl.editorMode === "last" ? "last" : "period",
    (tl.labels || []).slice().sort(), tl.labelMatch || "any", !!tl.includeComments, days
  ]);
  const timeOf = p => new Date(p.updatedAt).getTime() || 0;

  // ==========================================================================
  // 既読と設定の保存形式(ブラウザの IndexedDB に保存する)
  // 既読を短い形に詰め(小さくする)、意味のなくなった記録は保存のたびに消す(減らす)
  // ==========================================================================
  const PROP = {
    keepDays: 14,               // 表示期間を過ぎてからも既読を残す日数(期間内に戻ってくる更新のため)
    tombDays: 7,                // 「未読に戻した」記録を残す日数(別のタブ・PC と合わせるためだけに使う)
    epoch: Date.UTC(2020, 0, 1),
    maxEditors: 60
  };
  const utf8Len = str => (typeof TextEncoder === "function" ? new TextEncoder().encode(str).length : unescape(encodeURIComponent(str)).length);
  // 既読 1件 = "ページID(36進).版.操作時刻(2020年からの秒,36進)"
  const encId = id => /^\d+$/.test(String(id)) ? Number(id).toString(36) : "_" + String(id).replace(/[.,]/g, "");
  const decId = x => x[0] === "_" ? x.slice(1) : String(parseInt(x, 36));
  function packRead(read) {
    return Object.keys(read).map(id => {
      const r = read[id];
      return `${encId(id)}.${(r.v || 0).toString(36)}.${Math.max(0, Math.floor(((r.t || 0) - PROP.epoch) / 1000)).toString(36)}`;
    }).join(",");
  }
  function unpackRead(str) {
    const out = {};
    String(str || "").split(",").forEach(x => {
      const m = /^([^.]+)\.([0-9a-z]+)\.([0-9a-z]+)$/.exec(x);
      if (m) out[decId(m[1])] = { v: parseInt(m[2], 36), t: PROP.epoch + parseInt(m[3], 36) * 1000 };
    });
    return out;
  }
  // content property に分けて保存するときの名前と振り分け
  const SPLIT = {
    shards: 16,
    keyMeta: "cfr-meta",                               // グループの設定
    keyRead: i => "cfr-read-" + i.toString(16),        // 既読(ページIDで 16 に振り分け)
    maxChars: 30000                                    // 1つ 32KB の上限に対する安全な大きさ
  };
  const shardOf = id => { let h = 0; const t = String(id); for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0; return h % SPLIT.shards; };
  const settingsOf = st => ({ categories: st.categories, timelines: st.timelines, editorHistory: (st.editorHistory || []).slice(-PROP.maxEditors), links: st.links || [], important: st.important || [], spaceHistory: st.spaceHistory || [], display: st.display, settingsAt: st.settingsAt || 0, structAt: st.structAt || 0, viewAt: st.viewAt || 0 });
  // 設定を持たない(合わせるときに必ず負ける)形
  const noSettings = st => Object.assign({}, settingsOf(st), { settingsAt: 0, structAt: 0, viewAt: 0 });
  // 構成: カテゴリ(名前と並び)・グループの条件と並び・編集者の履歴
  const structSig = st => JSON.stringify({
    c: st.categories.map(c => [c.id, c.name]),
    t: st.timelines.map(t => { const o = Object.assign({}, t); delete o.view; delete o.unreadOnly; return o; }),
    e: (st.editorHistory || []).slice(-PROP.maxEditors),
    l: st.links || [],
    i: st.important || [],
    h: st.spaceHistory || []
  });
  // 見え方: 表示設定・列ごとの表示(未読/新規/更新/すべて)・カテゴリの開閉(タイムライン側で変えるもの)
  const viewSig = st => JSON.stringify({
    d: st.display,
    c: st.categories.map(c => [c.id, !!c.collapsed]),
    t: st.timelines.map(t => [t.id, t.view, t.unreadOnly])
  });
  function unpackState(value) {
    if (!value) return null;
    if (value.f === 2) return normalizeState(Object.assign({}, value.s, { read: unpackRead(value.r) }));
    return normalizeState(value);   // 以前の形式(そのままの JSON)
  }
  // 保存した記録から状態を取り出す(以前の版の { state } 形式にも対応)
  const recordState = rec => !rec ? null : rec.value ? unpackState(rec.value) : rec.state ? normalizeState(rec.state) : null;
  // 別のタブ・PC の保存と合わせる: 既読は操作の新しい方、グループの設定は後から変更した方
  function mergeStates(mine, theirs) {
    // 構成は構成を後から変えた方、見え方は見え方を後から変えた方を残す
    // (タイムラインで表示を切り替えただけのタブが、設定ページで足したグループを古い構成で上書きしないように)
    const sA = x => x.structAt != null ? x.structAt : (x.settingsAt || 0);
    const vA = x => x.viewAt != null ? x.viewAt : (x.settingsAt || 0);
    const sb = sA(theirs) > sA(mine) ? theirs : mine;
    const vb = vA(theirs) > vA(mine) ? theirs : mine;
    const vCat = new Map(vb.categories.map(c => [c.id, c])), vTl = new Map(vb.timelines.map(t => [t.id, t]));
    return normalizeState({
      categories: sb.categories.map(c => vCat.has(c.id) ? Object.assign({}, c, { collapsed: vCat.get(c.id).collapsed }) : c),
      timelines: sb.timelines.map(t => vTl.has(t.id) ? Object.assign({}, t, { view: vTl.get(t.id).view, unreadOnly: vTl.get(t.id).unreadOnly }) : t),
      editorHistory: sb.editorHistory, links: sb.links, important: sb.important, spaceHistory: sb.spaceHistory, display: vb.display,
      structAt: sA(sb), viewAt: vA(vb), settingsAt: Math.max(sA(sb), vA(vb)),
      read: mergeRead(theirs.read, mine.read)
    });
  }

  const stores = new Map();

  function getStore(opts) {
    const id = opts.profile;
    if (!stores.has(id)) stores.set(id, createStore(opts));
    return stores.get(id);
  }

  function createStore(opts) {
    const source = window.CFR_SOURCE || ConfluenceSource(opts);
    const listeners = new Set();
    const s = {
      source, opts,
      ready: false, error: null, user: null,
      state: { categories: [], timelines: [], read: {}, editorHistory: [], links: [], important: [], spaceHistory: [], display: { height: null, width: null, limit: null, max: null, theme: null, hideEmpty: false, cardDiff: null, openIn: null, unreadColor: null, updatedColor: null } }, version: null,
      cache: {}, errors: {}, loading: {}, fetchedAt: null, fromCache: false,
      spaces: [], editors: [], labels: [], saveError: null
    };
    let saveTimer = null;
    let initPromise = null;

    const emit = (why, id) => listeners.forEach(fn => { try { fn(why, id); } catch (e) { console.error(e); } });

    s.on = fn => { listeners.add(fn); return () => listeners.delete(fn); };

    // 1回の取得件数と1グループの上限(グループ設定の「表示設定」が優先、なければマクロの属性か既定)
    s.limit = () => s.state.display.limit || opts.limit;
    s.max = () => s.state.display.max || opts.max;

    s.readEntry = p => s.state.read[p.id];
    s.isUnread = p => { const r = s.readEntry(p); return !r || (r.v || 0) < p.version; };
    s.isUpdated = p => { const r = s.readEntry(p); return !!r && (r.v || 0) > 0 && r.v < p.version; };
    s.displayName = editor => (editor && (editor.displayName || editor.username)) || "不明";
    s.userCache = {}; // 検索で見つかったユーザーの表示名
    s.searchUsers = async (q) => {
      if (!source.searchUsers) return [];
      const list = await source.searchUsers(q);
      list.forEach(u => { s.userCache[u.username] = u.displayName; });
      return list;
    };
    s.nameOf = u => {
      if (s.userCache[u]) return s.userCache[u];
      const e = s.editors.find(x => x.username === u);
      if (e) return e.displayName;
      for (const t of s.state.timelines) { if (t.editorNames && t.editorNames[u]) return t.editorNames[u]; }
      const h = s.state.editorHistory.find(x => x.username === u);
      if (h && h.displayName) return h.displayName;
      for (const id in s.cache) { const p = (s.cache[id] || []).find(x => x.editor.username === u); if (p) return p.editor.displayName; }
      return u;
    };

    // 設定(既読・タイムライン定義)だけを先に読み、ページの取得は待たずに裏で始める
    s.init = (o) => {
      if (!initPromise) {
        initPromise = (async () => {
          try {
            s.user = await source.getUser().catch(() => null);
            await loadSyncInfo();
            let saved = await loadLocal().catch(() => null);
            // このブラウザに記録がない(初めて開く PC・控えを消した)ときは、同期ページから設定と既読を読むまで「読み込み中」を出す
            const first = !saved;
            s.state = saved || normalizeState(window.CFR_INITIAL_STATE || null);
            rememberSettings(s.state);
            try { const pk = packState(s.state); s.storage.bytes = pk.bytes; s.storage.count = pk.count; } catch (e) {}
            updateRemoteInfo();
            if (first) scheduleSave();
            if (syncOn()) {
              if (first || !syncInfo.lastSyncAt) {
                // 一度も同期していない: 同期ページ全体を読む(数十秒かかってもよいように、表示は待たない)
                s.sync.initial = first;
                runSync("初回の読み込み", async () => {
                  try {
                    const { st, empty } = await pullAll();
                    if (st) applySaved(st, true);
                    syncInfo.lastSyncAt = syncInfo.lastCheckAt = Date.now();
                    syncInfo.seenAt = (lastSeen && lastSeen.at) || 0;
                    if (lastSeen) { journal.j = lastSeen.j || ""; journal.js = lastSeen.js || 0; const jo = unpackRead(journal.j); if (Object.keys(jo).length) applyOps(jo, null); }
                    if (empty) markAll();   // 同期ページが空(以前の保存先から引き継いだ・使い始め): このブラウザの内容を書く
                    ok();
                  } catch (e) { fail("同期ページを読めませんでした", e); }
                  finally { s.sync.initial = false; saveSyncInfo(); emit("state"); }
                });
              } else {
                if (pendingCount()) flushPush();   // 前回送れなかった分
                check();                          // 最後に書いた PC を確かめる(表示は待たない)
              }
            }
            markShown();
            listenOtherTabs();
            // 前回の控えがあれば先に出す(遅いときは待たずに進む)
            await Promise.race([loadCache(), new Promise(r => setTimeout(r, 1500))]);
            s.ready = true;
            emit("state");
            if (wantFetch) startFetch();
          } catch (e) {
            s.error = e.message || String(e);
            emit("error");
          }
        })();
      }
      // タイムライン表示があるときだけページを取得する(設定画面だけのページでは取得しない)
      if (!o || o.fetch !== false) { wantFetch = true; if (s.ready) startFetch(); }
      if (o && o.meta) s.loadMeta();
      return initPromise;
    };
    let wantFetch = false, fetchStarted = false;
    function startFetch() { if (fetchStarted) return; fetchStarted = true; s.fetchAll(); }

    // スペース・編集者の候補(グループ設定でだけ使う。タイムライン表示では読まない)
    let metaPromise = null;
    s.loadMeta = () => {
      if (!metaPromise) {
        metaPromise = (async () => {
          const res = await Promise.all([
            source.listSpaces ? source.listSpaces().catch(() => []) : [],
            source.listEditors ? source.listEditors({ days: opts.days }).catch(() => []) : [],
            source.listLabels ? source.listLabels({ days: opts.days }).catch(() => []) : []
          ]);
          s.spaces = res[0]; s.editors = res[1]; s.labels = res[2];
          emit("meta");
        })();
      }
      return metaPromise;
    };

    // ---- 控えの読み書き ----
    // 編集者を指定したグループの「期間内にその人が更新したか」の答え。metaKey -> { ページID: [版, by|0] }
    // (当てはまらなかったページの答えも覚え、開き直しても版の履歴を読み直さないように)
    s.hist = {};
    const HIST_MAX = 3000;
    function knownOf(tl) {
      const h = s.hist[metaKey(tl)] || {}, m = new Map();
      Object.keys(h).forEach(id => m.set(id, { version: h[id][0], by: h[id][1] || null }));
      (s.cache[tl.id] || []).forEach(p => { if (p.by) m.set(p.id, { version: p.version, by: p.by }); });
      return m;
    }
    function rememberHist(tl, checked) {
      const mk = metaKey(tl), h = Object.assign({}, s.hist[mk]);
      checked.forEach((v, id) => { delete h[id]; h[id] = [v.version, v.by || 0]; });   // 新しい答えを後ろへ
      const ids = Object.keys(h);
      if (ids.length > HIST_MAX) ids.slice(0, ids.length - HIST_MAX).forEach(id => delete h[id]);
      s.hist[mk] = h;
    }
    // ---- 版の履歴の確認(裏で順に) ----
    // 取得の列(同時3本)を履歴の確認で待たせないよう、確認は別の列で行い、当てはまったページを後から列に足す
    s.checking = {};   // tlId -> 残りの確認数
    const checkQ = [], checkKeys = new Set();
    let checkRunning = 0;
    const checkServed = {};   // tlId -> 確かめた数(順番に回すため)
    function queueChecks(tl, list) {
      if (!list || !list.length || !source.checkEdit) return;
      const mk = metaKey(tl);
      list.forEach(p => {
        const key = mk + "|" + p.id + ":" + p.version;
        if (checkKeys.has(key)) return;
        checkKeys.add(key);
        checkQ.push({ key, tlId: tl.id, mk, page: p, editors: tl.editors.slice(), since: Date.now() - opts.days * 86400000 });
        s.checking[tl.id] = (s.checking[tl.id] || 0) + 1;
      });
      emit("status", tl.id);
      pumpChecks();
    }
    function pumpChecks() {
      // 同時に走らせる数は source 側でも2本に絞っている。開いているタブのカテゴリの分を先に確かめる
      while (checkRunning < 2 && checkQ.length) {
        // グループの順番に1件ずつ(大きなグループの確認に、小さなグループが待たされないように)
        const inRow = s.focusRow ? new Set(s.state.timelines.filter(t => (t.categoryId || "__loose__") === s.focusRow).map(t => t.id)) : null;
        let i = -1, best = Infinity;
        for (let j = 0; j < checkQ.length; j++) {
          const c = checkQ[j], score = (checkServed[c.tlId] || 0) + (inRow && !inRow.has(c.tlId) ? 1e9 : 0);
          if (score < best) { best = score; i = j; }
        }
        const job = checkQ.splice(i, 1)[0];
        checkServed[job.tlId] = (checkServed[job.tlId] || 0) + 1;
        checkRunning++;
        runCheck(job).finally(() => { checkRunning--; pumpChecks(); });
      }
    }
    async function runCheck(job) {
      const b = await source.checkEdit(job.page, job.editors, job.since);
      checkKeys.delete(job.key);
      s.checking[job.tlId] = Math.max(0, (s.checking[job.tlId] || 1) - 1);
      const tl = s.state.timelines.find(t => t.id === job.tlId);
      if (!tl || metaKey(tl) !== job.mk) return;                 // 条件が変わった
      if (b !== undefined) rememberHist(tl, new Map([[job.page.id, { version: job.page.version, by: b }]]));
      const list = s.cache[tl.id] || [];
      if (b && new Date(b.at).getTime() >= job.since && !list.some(p => p.id === job.page.id && p.version >= job.page.version)) {
        const p = Object.assign({}, job.page, { by: b });
        s.cache[tl.id] = list.filter(x => x.id !== p.id).concat(p).sort((x, y) => timeOf(y) - timeOf(x));
        s.noteTitles([p]);
        saveCacheSoon();
        emit("pages", tl.id);
      } else {
        if (b !== undefined) saveCacheSoon();
        emit("status", tl.id);
      }
    }

    s.meta = {};   // tlId|条件 -> { fetchedAt: 前回取得を始めた時刻, fullAt: 前回の全件取得, truncated }
    const metaKey = tl => tl.id + "|" + sigOf(tl, opts.days);
    const cacheKey = () => s.user && s.user.username ? `${location.origin}|${s.user.username}|${opts.profile}` : null;

    // 設定画面の「全件を取り直す」で要求された時刻(タイムラインを開いていないタブからの要求も、次に開いたときに効かせる)
    const fullKey = () => `cfr-full:${location.origin}|${opts.profile}`;
    const fullRequestedAt = () => { try { return +localStorage.getItem(fullKey()) || 0; } catch (e) { return 0; } };
    async function loadCache() {
      const key = cacheKey();
      if (!key) return;
      try {
        const reqAt = fullRequestedAt();
        const rec = await cacheGet(key);
        if (rec && rec.user === s.user.username && Date.now() - (rec.savedAt || 0) < CACHE.ttlMs) {
          const from = Date.now() - opts.days * 86400000;
          s.state.timelines.forEach(tl => {
            const g = rec.groups && rec.groups[metaKey(tl)];
            if (!g || s.cache[tl.id]) return;
            const by = g.by || {};
            s.cache[tl.id] = g.ids.map(id => rec.pages[id] && (by[id] ? Object.assign({}, rec.pages[id], { by: by[id] }) : rec.pages[id]))
              .filter(p => p && timeOf(p) >= from && (!p.by || new Date(p.by.at).getTime() >= from));
            if (g.hist) s.hist[metaKey(tl)] = g.hist;
            s.noteTitles(s.cache[tl.id]);
            s.meta[metaKey(tl)] = { fetchedAt: g.fetchedAt, fullAt: reqAt > (g.fullAt || 0) ? 0 : g.fullAt, truncated: !!g.truncated };
            s.truncated[tl.id] = !!g.truncated;
            s.fromCache = true;
          });
          if (s.fromCache) s.fetchedAt = new Date(rec.savedAt);
        }
      } catch (e) { /* 控えが使えない環境では全件取得だけで動く */ }
      const sweep = () => cacheSweep(`${location.origin}|`, s.user.username).catch(() => {});
      idle(sweep);
    }

    let cacheTimer = null;
    function saveCacheSoon() {
      clearTimeout(cacheTimer);
      cacheTimer = setTimeout(() => {
        const key = cacheKey();
        if (!key) return;
        const groups = {}, pages = {};
        s.state.timelines.forEach(tl => {
          const mk = metaKey(tl), m = s.meta[mk], list = s.cache[tl.id];
          if (!m || !list) return;
          // 指定した人の更新(by)はグループごとに違うので、ページとは別にグループの側に持つ
          const by = {};
          list.forEach(p => { if (p.by) by[p.id] = p.by; });
          groups[mk] = { ids: list.map(p => p.id), fetchedAt: m.fetchedAt, fullAt: m.fullAt, truncated: m.truncated, by, hist: s.hist[mk] || null };
          // 同じページは1回だけ持つ(列によって取得時刻が違うときは新しい版を残す)
          list.forEach(p => {
            const q = pages[p.id];
            if (!q || (q.version || 0) < (p.version || 0) || timeOf(q) < timeOf(p)) { const c = Object.assign({}, p); delete c.by; pages[p.id] = c; }
          });
        });
        cachePut(key, { user: s.user.username, savedAt: Date.now(), groups, pages }).catch(() => {});
      }, 800);
    }

    // 差分取得の結果を前回の一覧に重ねる
    function mergeList(old, res, tl) {
      const map = new Map();
      (old || []).forEach(p => map.set(p.id, p));
      (res.seenIds || []).forEach(id => map.delete(id));   // 取得したが条件から外れたもの
      res.pages.forEach(p => map.set(p.id, p));             // 新しい版で置き換え
      const from = Date.now() - opts.days * 86400000;
      let pc = 0, cc = 0, cut = false;
      const list = Array.from(map.values())
        .filter(p => timeOf(p) >= from && (!p.by || new Date(p.by.at).getTime() >= from))   // 期間を過ぎたもの(指定した人の更新が期間を過ぎたものも)
        .sort((a, b) => timeOf(b) - timeOf(a))
        .filter(p => {                                      // 上限はページとコメントで別々
          const ok = p.kind === "comment" ? ++cc <= s.max() : ++pc <= s.max();
          if (!ok) cut = true;
          return ok;
        });
      return { list, cut };
    }

    // ---- 取得キュー: 同時取得数を絞り、列ごとに 待機中 → 取得中 → 完了 を管理 ----
    s.status = {};     // tlId -> "queued" | "loading" | "done" | "error"
    s.progress = {};   // tlId -> これまでに受け取った件数
    s.truncated = {};  // tlId -> 上限で打ち切ったか
    const queue = [];
    const rerun = {};
    const forceFull = {};  // tlId -> 次の取得を全件にする
    let active = 0;
    let idleWaiters = [];

    s.isBusy = id => s.status[id] === "queued" || s.status[id] === "loading";
    s.busyCount = () => s.state.timelines.filter(t => s.isBusy(t.id)).length;

    function enqueue(tl, front, full) {
      if (full) forceFull[tl.id] = true;
      const st = s.status[tl.id];
      if (st === "loading") { rerun[tl.id] = true; return; }
      if (st === "queued") {
        if (front) { const i = queue.indexOf(tl.id); if (i > 0) { queue.splice(i, 1); queue.unshift(tl.id); } }
        return;
      }
      s.status[tl.id] = "queued";
      if (front) queue.unshift(tl.id); else queue.push(tl.id);
      emit("status", tl.id);
      pump();
    }

    function pump() {
      while (active < opts.concurrency && queue.length) {
        const id = queue.shift();
        const tl = s.state.timelines.find(t => t.id === id);
        if (!tl) { delete s.status[id]; continue; }
        run(tl);
      }
      if (!active && !queue.length) { const w = idleWaiters; idleWaiters = []; w.forEach(fn => fn()); }
    }

    async function run(tl) {
      active++;
      const id = tl.id;
      const hadCache = !!s.cache[id];
      const mk = metaKey(tl), m = s.meta[mk];
      const startedAt = Date.now();
      // 前回の一覧が同じ条件で手元にあり、全件取得から時間がたっていなければ差分だけ取る
      const incremental = !forceFull[id] && hadCache && m && m.fetchedAt && (startedAt - (m.fullAt || 0)) < CACHE.fullEveryMs;
      delete forceFull[id];
      s.status[id] = "loading"; s.progress[id] = 0;
      emit("status", id);
      try {
        const r = await source.fetchTimeline(tl, {
          days: opts.days, pageSize: s.limit(), maxTotal: s.max(),
          since: incremental ? m.fetchedAt - CACHE.overlapMs : null,
          known: knownOf(tl),   // 版の履歴を確かめた答えを使い回す
          onProgress: (pages, info) => {
            s.progress[id] = info.fetched;
            if (!hadCache) s.cache[id] = pages; // 初回は届いた分から順に表示する
            emit("progress", id);
          }
        });
        const res = Array.isArray(r) ? { pages: r, truncated: false } : r;
        if (res.checked) rememberHist(tl, res.checked);
        if (res.unchecked && res.unchecked.length) setTimeout(() => queueChecks(tl, res.unchecked), 0);   // 列を書き換えたあとで足す
        if (incremental) {
          const mg = mergeList(s.cache[id], res, tl);
          s.cache[id] = mg.list;
          s.truncated[id] = !!(m.truncated || res.truncated || mg.cut);
        } else {
          s.cache[id] = res.pages;
          s.truncated[id] = !!res.truncated;
        }
        s.noteTitles(s.cache[id]);
        s.meta[mk] = { fetchedAt: startedAt, fullAt: incremental ? m.fullAt : startedAt, truncated: s.truncated[id] };
        saveCacheSoon();
        delete s.errors[id];
        s.status[id] = "done";
      } catch (e) {
        s.errors[id] = e.message || String(e);
        if (!hadCache) s.cache[id] = [];
        s.status[id] = "error";
      }
      s.fetchedAt = new Date();
      active--;
      emit("pages", id);
      if (rerun[id]) {
        delete rerun[id];
        const cur = s.state.timelines.find(t => t.id === id);
        if (cur) enqueue(cur, true);
      }
      pump();
    }

    // full: 再読み込みボタンなど、差分ではなく全件で取り直すとき
    s.fetchOne = (tl, full) => { enqueue(tl, true, full); return s.whenIdle(); };

    // 開いている行のタイムラインを先に、折りたたまれた行は後回しで取得する
    s.fetchAll = (full) => {
      const rows = rowsOf(s.state);
      const open = [], later = [];
      // 開いているタブのカテゴリを先に取得する(タブ表示でないときは、たたんだカテゴリを後に)
      const focus = s.focusRow;
      rows.forEach(r => {
        const id = r.cat ? r.cat.id : "__loose__";
        const bucket = focus ? (id === focus ? open : later) : ((r.cat && r.cat.collapsed) ? later : open);
        r.tls.forEach(t => bucket.push(t));
      });
      open.concat(later).forEach(t => enqueue(t, false, full));
      return s.whenIdle();
    };

    // 全件の取り直しを要求する(このタブでタイムラインを表示していれば取り直し、ほかのタブにも知らせる)
    s.requestFull = () => {
      try { localStorage.setItem(fullKey(), String(Date.now())); } catch (e) {}
      if (fetchStarted) s.fetchAll(true);
      if (channel) channel.postMessage({ key: stateKey(), from: tabId, type: "full" });
    };
    // 前回の全件取得の時刻(グループの中で一番古いもの)
    s.lastFullAt = () => {
      const t = s.state.timelines.map(tl => (s.meta[metaKey(tl)] || {}).fullAt || 0);
      return t.length && t.every(x => x) ? Math.min.apply(null, t) : 0;
    };

    s.whenIdle = () => new Promise(res => { if (!active && !queue.length) res(); else idleWaiters.push(res); });

    // グループ設定のプレビュー(1リクエスト分だけ)
    s.preview = async (tl) => {
      const r = await source.fetchTimeline(tl, { days: opts.days, pageSize: s.limit(), maxTotal: s.limit() });
      return Array.isArray(r) ? r : r.pages;
    };

    // ページの最新の名前(コメントのカードは取得時点の親ページ名を持つので、名前が変わったらこちらで上書きする)
    s.titles = {};
    const titleAt = {};
    s.noteTitles = list => (list || []).forEach(p => {
      if (p.kind === "comment") return;
      const t = timeOf(p);
      if (!titleAt[p.id] || titleAt[p.id] <= t) { titleAt[p.id] = t; s.titles[p.id] = p.title; }
    });
    s.titleOf = p => (p.kind === "comment" && p.pageId && s.titles[p.pageId]) || p.title;

    s.allPages = () => {
      const map = new Map();
      s.state.timelines.forEach(t => (s.cache[t.id] || []).forEach(p => map.set(p.id, p)));
      return Array.from(map.values());
    };

    s.markRead = (pages) => {
      const before = {};
      pages.forEach(p => { before[p.id] = s.state.read[p.id] || null; s.state.read[p.id] = { v: p.version, t: Date.now() }; });
      scheduleSave(); s.markDirtyRead(pages.map(p => p.id)); emit("read", pages.map(p => p.id));
      return before;
    };

    s.markUnread = (pages) => {
      const before = {};
      // 消さずに「未読に戻した」記録(v:0)を残す。別のタブの保存と合わせたときに既読が復活しないように
      pages.forEach(p => { before[p.id] = s.state.read[p.id] || null; s.state.read[p.id] = { v: 0, t: Date.now() }; });
      scheduleSave(); s.markDirtyRead(pages.map(p => p.id)); emit("read", pages.map(p => p.id));
      return before;
    };

    s.restoreRead = (snapshot) => {
      Object.keys(snapshot).forEach(id => { s.state.read[id] = snapshot[id] ? Object.assign({}, snapshot[id], { t: Date.now() }) : { v: 0, t: Date.now() }; });
      scheduleSave(); s.markDirtyRead(Object.keys(snapshot)); emit("read", Object.keys(snapshot));
    };

    s.setTimelines = (list, refetchIds) => {
      s.state.timelines = list;
      Object.keys(s.cache).forEach(id => { if (!list.find(t => t.id === id)) delete s.cache[id]; });
      scheduleSave(); emit("state");
      // 取り直しはタイムラインを表示しているときだけ(設定画面だけのタブでは、表示側のタブが条件の変化に気づいて取り直す)
      if (fetchStarted) (refetchIds || []).forEach(id => { const t = list.find(x => x.id === id); if (t) s.fetchOne(t); });
    };

    // グループに追加したことがある編集者として覚える(名前が分かれば更新する)
    s.rememberEditors = (list) => {
      const hist = s.state.editorHistory.slice();
      let changed = false;
      list.forEach(e => {
        const i = hist.findIndex(x => x.username === e.username);
        if (i < 0) { hist.push({ username: e.username, displayName: e.displayName || "" }); changed = true; }
        else if (e.displayName && e.displayName !== e.username && hist[i].displayName !== e.displayName) { hist[i] = { username: e.username, displayName: e.displayName }; changed = true; }
      });
      if (changed) { s.state.editorHistory = hist; scheduleSave(); }
    };

    s.updateTimeline = (id, patch) => {
      s.state.timelines = s.state.timelines.map(t => t.id === id ? Object.assign({}, t, patch) : t);
      scheduleSave(); emit("state");
    };

    // カテゴリ一覧の差し替え。消えたカテゴリに属していたタイムラインは未分類へ
    s.setCategories = (list) => {
      const ids = new Set(list.map(c => c.id));
      s.state.categories = list;
      s.state.timelines = s.state.timelines.map(t => (t.categoryId && !ids.has(t.categoryId)) ? Object.assign({}, t, { categoryId: null }) : t);
      scheduleSave(); emit("state");
    };

    // 重要な更新者(構成として同期する)
    s.setImportant = (list) => {
      s.state.important = list.filter(e => e && e.username).map(e => ({ username: e.username, displayName: e.displayName || "" }));
      scheduleSave(); emit("state");
    };
    // 最後に更新した人か、グループで指定した人の期間内の更新が重要な更新者なら true
    s.isImportant = p => {
      const imp = s.state.important;
      if (!imp || !imp.length || !p) return false;
      return imp.some(e => e.username === (p.editor && p.editor.username) || (p.by && e.username === p.by.username));
    };
    // グループに設定したスペースを覚える(名前が分かれば更新する)
    s.rememberSpaces = (keys) => {
      const hist = s.state.spaceHistory.slice();
      let changed = false;
      keys.forEach(k => {
        const sp = (s.spaces || []).find(x => x.key === k), name = sp ? sp.name : "";
        const i = hist.findIndex(x => x.key === k);
        if (i < 0) { hist.push({ key: k, name }); changed = true; }
        else if (name && hist[i].name !== name) { hist[i] = { key: k, name }; changed = true; }
      });
      if (changed) { s.state.spaceHistory = hist.slice(-200); scheduleSave(); }
    };

    // 検索バーの下のリンク一覧の差し替え(構成として同期する)
    s.setLinks = (list) => {
      s.state.links = normalizeLinks(list);
      scheduleSave(); emit("state");
    };

    s.setDisplay = (patch) => {
      const before = s.state.display;
      s.state.display = Object.assign({}, s.state.display, patch);
      scheduleSave(); emit("state");
      // 取得件数・上限を変えたら、すべてのグループを全件で取り直す
      if (("limit" in patch && patch.limit !== before.limit) || ("max" in patch && patch.max !== before.max)) s.fetchAll(true);
    };

    s.updateCategory = (id, patch) => {
      s.state.categories = s.state.categories.map(c => c.id === id ? Object.assign({}, c, patch) : c);
      scheduleSave(); emit("state");
      // 展開されたカテゴリで、まだ待機中のタイムラインを先頭に回す
      if (patch.collapsed === false) s.state.timelines.filter(t => t.categoryId === id && s.status[t.id] === "queued").forEach(t => enqueue(t, true));
    };

    function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(flush, 200); }
    // 離れるときは、ためている保存をすぐ行う
    const flushLocalNow = () => { if (saveTimer) { clearTimeout(saveTimer); flush(); } };

    const stateKey = () => `${location.origin}|${(s.user && s.user.username) || "_"}|${opts.profile}`;
    const tabId = Math.random().toString(36).slice(2);
    let channel = null;

    // ==== 保存 ====
    // 既読と設定の本体は、このブラウザ(IndexedDB)に持つ(残すルールは同期ページと同じ)。表示はいつもここから行う。
    // 同期ページ(content property)は PC の間で合わせるためだけに使う。同期ページへの通信は1回に数十秒かかってもよいように:
    //   ・表示も操作も同期ページを待たない(初めての PC だけ「読み込み中」を出して待つ)
    //   ・同期ページへの通信は、ブラウザ全体(タブをまたいで)で1つずつ順番に行う(Confluence の他の通信をふさがない)
    //   ・書き込みは数秒ためてまとめ、未送信の分はこのブラウザに記録して、閉じても次に開いたときに送る
    //   ・開いたとき・しばらくして戻ったときは cfr-last(数十バイト)だけを読み、別の PC が書いていれば変わった property だけを読む
    const syncPage = () => opts.syncPage || opts.settingsPage;   // 同期ページ(data-sync-page。なければ以前の設定ページ)
    const syncOn = () => !!(syncPage() && source.listProps && source.putProp && source.getProp);
    s.storage = { where: "browser", bytes: 0, count: 0, props: [], dropped: 0, log: [], lastSyncAt: 0, lastShownAt: 0, loadMs: null };
    s.syncing = false;      // 同期ページの通信中
    s.syncError = null;
    // 同期の状態(画面に出す): job 実行中の作業 / pending 未送信の property 数 / times 通信ごとの所要時間(ms) / initial 初めての PC で読み込み中
    s.sync = { job: null, pending: 0, times: {}, lastOkAt: 0, lastCheckAt: 0, initial: false };
    const remote = { ver: {}, sent: {} };   // 同期ページの property ごとの版と、最後に読み書きした内容
    const slog = (msg) => { s.storage.log.unshift(`${new Date().toTimeString().slice(0, 8)} ${msg}`); s.storage.log.length = Math.min(s.storage.log.length, 30); };
    const SYNC = {
      pushDelay: 8000,         // 最後の操作からこれだけ待ってまとめて書く
      pushMaxWait: 30000,      // 操作が続いても、これより長くはためない
      recheckAfter: 30000,     // 画面に戻ったとき、前回の確認からこれ以上たっていれば確かめる
      pollEvery: 3 * 60000,    // 開いて見ている間も、これごとに確かめる(別の PC で変えた設定・既読を取り込むため)
      timeout: 120000,         // 1回の通信の打ち切り
      retry: [60000, 5 * 60000, 15 * 60000],   // 失敗したときの再試行の間隔
      slowMs: 5000             // これより遅ければ「同期ページが重い」と知らせる
    };
    const KEY_LAST = "cfr-last";   // 最後に既読・設定を書いた PC と時刻と、そのときの各 property の版 { pc, at, v }
    const allKeys = () => [SPLIT.keyMeta].concat(Array.from({ length: SPLIT.shards }, (_, i) => SPLIT.keyRead(i)));

    // 前回の同期・取り込んだ cfr-last の時刻・property の版・未送信の property(このブラウザに記録)
    const syncKey = () => `sync|${stateKey()}`;
    const syncInfo = { lastShownAt: 0, lastSyncAt: 0, seenAt: 0, lastCheckAt: 0, lastOkAt: 0, page: null };
    // この PC(ブラウザ)の名札。一度作ったらこのブラウザに残す
    const myPc = (() => {
      if (window.CFR_PC_ID) return String(window.CFR_PC_ID);   // 負荷検証で別の PC をまねるとき
      const k = "cfr-pc:" + location.origin;
      try { let v = localStorage.getItem(k); if (!v) { v = Math.random().toString(36).slice(2, 10); localStorage.setItem(k, v); } return v; }
      catch (e) { return "tab-" + Math.random().toString(36).slice(2, 10); }
    })();
    s.storage.pc = myPc;
    async function loadSyncInfo() {
      let rec = null;
      try { rec = await stateGet(syncKey()); } catch (e) { rec = null; }
      if (rec && rec.page === syncPage()) {
        ["lastShownAt", "lastSyncAt", "seenAt", "lastCheckAt", "lastOkAt"].forEach(k => { syncInfo[k] = rec[k] || 0; });
        remote.ver = Object.assign({}, rec.ver || {});
        const pd = rec.pend || {};
        (pd.ids || []).forEach(id => pend.ids.add(id));
        pend.meta = !!pd.meta; pend.all = !!pd.all;
        if (rec.journal) { journal.j = rec.journal.j || ""; journal.js = rec.journal.js || 0; }
      }
      syncInfo.page = syncPage();
      reflectSync();
    }
    function reflectSync() {
      s.storage.lastShownAt = syncInfo.lastShownAt;
      s.storage.lastSyncAt = syncInfo.lastSyncAt;
      s.sync.lastOkAt = syncInfo.lastOkAt;
      s.sync.lastCheckAt = syncInfo.lastCheckAt;
      s.sync.pending = pendingCount();
    }
    function saveSyncInfo() {
      reflectSync();
      const rec = Object.assign({}, syncInfo, { ver: Object.assign({}, remote.ver), pend: { ids: Array.from(pend.ids), meta: pend.meta, all: pend.all }, journal: Object.assign({}, journal) });
      return stateUpdate(syncKey(), () => rec).catch(() => {});
    }
    const markShown = () => { syncInfo.lastShownAt = Date.now(); saveSyncInfo(); };

    async function loadLocal() { return recordState(await stateGet(stateKey())); }

    // ---- 同期ページへの通信は1つずつ(このブラウザのタブをまたいで順番に) ----
    let qTail = Promise.resolve();
    function runSync(name, fn) {
      const job = async () => {
        s.sync.job = name; s.syncing = true; emit("saved");
        try { return await fn(); }
        finally { s.sync.job = null; s.syncing = false; emit("saved"); }
      };
      const locked = () => (navigator.locks && navigator.locks.request) ? navigator.locks.request("cfr-sync|" + stateKey(), job) : job();
      const p = qTail.then(locked, locked);
      qTail = p.catch(() => {});
      return p;
    }
    // 1回の通信。所要時間を記録し、打ち切りを付ける
    async function call(kind, fn) {
      const t0 = Date.now();
      try { return await fn({ timeout: SYNC.timeout }); }
      finally { s.sync.times[kind] = Date.now() - t0; }
    }
    const fail = (what, e) => {
      s.syncError = `${what}: ${e.name === "AbortError" ? "時間がかかりすぎたので打ち切りました" : (e.message || e)}`;
      slog(s.syncError);
      scheduleRetry();
    };
    const ok = () => { s.syncError = null; syncInfo.lastOkAt = Date.now(); retryStep = 0; };
    let retryTimer = null, retryStep = 0;
    function scheduleRetry() {
      clearTimeout(retryTimer);
      const wait = SYNC.retry[Math.min(retryStep++, SYNC.retry.length - 1)];
      retryTimer = setTimeout(() => { if (document.visibilityState !== "hidden") { flushPush(); check(true); } }, wait);
    }

    // ---- 読む ----
    // 同期ページ全体を読む(初めての PC・今すぐ同期・cfr-last に版の一覧がないとき)
    let lastSeen = null;
    async function pullFrom(page, own) {
      const props = await call("list", o => source.listProps(page, o));
      let meta = null, read = {}, found = false, jops = {};
      props.forEach(p => {
        if (p.key === KEY_LAST) {
          jops = unpackRead((p.value && p.value.j) || "");   // 最近の既読の操作(16 個の property より新しいことがある)
          if (own) { remote.ver[p.key] = p.version; lastSeen = p.value; s.storage.lastWriter = p.value ? { pc: p.value.pc, at: p.value.at } : null; }
          return;
        }
        if (p.key !== SPLIT.keyMeta && p.key.indexOf("cfr-read-") !== 0) return;
        found = true;
        if (own) { remote.ver[p.key] = p.version; remote.sent[p.key] = JSON.stringify(p.value); }
        if (p.key === SPLIT.keyMeta) meta = p.value;
        else Object.assign(read, unpackRead(p.value && p.value.r));
      });
      if (!found) return null;
      return normalizeState(Object.assign({}, meta && meta.s, { read: mergeOps(read, jops) }));
    }
    // 同期ページが空なら、以前の保存先(設定ページの content property)から引き継ぐ
    async function pullAll() {
      const t0 = Date.now();
      lastSeen = null;
      let st = await pullFrom(syncPage(), true);
      const empty = !st;
      let from = "同期ページ";
      if (!st && opts.settingsPage && opts.settingsPage !== syncPage()) {
        st = await pullFrom(opts.settingsPage, false);
        if (st) from = "以前の保存先(設定ページ)";
      }
      s.storage.loadMs = Date.now() - t0;
      slog(st ? `${from}をすべて読み込み(${(s.storage.loadMs / 1000).toFixed(1)}秒・既読 ${Object.keys(st.read).length.toLocaleString()} 件)` : "同期ページは空でした");
      return { st, empty };
    }
    // 変わった property だけを読む(cfr-last に書いた側の版の一覧と、こちらが知っている版を比べる)
    async function pullChanged(last) {
      const keys = allKeys().filter(k => last.v[k] != null && last.v[k] !== remote.ver[k]);
      if (!keys.length) return null;
      let meta = null, read = {};
      for (const k of keys) {
        const r = await call("get", o => source.getProp(syncPage(), k, o));
        if (!r) continue;
        remote.ver[k] = r.version; remote.sent[k] = JSON.stringify(r.value);
        if (k === SPLIT.keyMeta) meta = r.value;
        else Object.assign(read, unpackRead(r.value && r.value.r));
      }
      slog(`別の PC(${last.pc})の書き込みから ${keys.length} 個を読み込み`);
      // 設定を読まなかったときは今の設定のまま(既読だけ合わせる)
      const base = meta ? meta.s : noSettings(s.state);
      return normalizeState(Object.assign({}, base, { read }));
    }
    // ---- cfr-last: 最後に書いた PC と、最近の既読の操作(ジャーナル) ----
    // { pc, at, v: 各 property の版, j: 最近の既読の操作(既読と同じ詰め方), js: j がこの時刻以降の操作をすべて含む }
    // 書く側は既読の操作を j に足して cfr-last だけを書く(1回の通信)。読む側も cfr-last を読むだけで取り込める。
    // j が大きくなったら(JMAX)、j の分を 16 個の property に書き移して j を空にする(たまにだけ)
    const JMAX = 24000;
    const journal = { j: "", js: 0 };   // 最後に読み書きした cfr-last の j と js(このブラウザに記録)
    // 既読の操作を合わせる(操作の新しい方)
    const mergeOps = (a, b) => { const out = Object.assign({}, a); Object.keys(b).forEach(id => { if (!out[id] || (b[id].t || 0) >= (out[id].t || 0)) out[id] = b[id]; }); return out; };
    // 大きすぎるときは古い操作から落とし、落とした分だけ js を進める(js より前は 16 個の property を読む)
    function fitJournal(ops, js) {
      let ids = Object.keys(ops).sort((x, y) => (ops[y].t || 0) - (ops[x].t || 0));
      let packed = packRead(ops);
      while (packed.length > JMAX && ids.length) {
        const cut = ids.splice(Math.floor(ids.length * 0.8));
        js = Math.max(js, (ops[cut[0]].t || 0) * 1 + 1);
        const keep = {}; ids.forEach(id => { keep[id] = ops[id]; });
        ops = keep; packed = packRead(ops);
      }
      return { j: packed, js };
    }
    // 取り込む: 既読の操作(と、必要なら設定)を合わせる
    function applyOps(ops, meta) {
      if (!Object.keys(ops).length && !meta) return;
      const base = meta ? meta.s : noSettings(s.state);
      applySaved(normalizeState(Object.assign({}, base, { read: ops })), true);
    }
    // cfr-last を取り込む。j で足りないとき(前回の同期より前に j が切り詰められていた)は、変わった property を読む
    async function takeLast(last, versionOfLast) {
      if (versionOfLast != null) remote.ver[KEY_LAST] = versionOfLast;
      s.storage.lastWriter = { pc: last.pc, at: last.at };
      journal.j = last.j || ""; journal.js = last.js || 0;
      if ((last.at || 0) <= (syncInfo.seenAt || 0)) return false;
      let ops = unpackRead(last.j || ""), meta = null;
      const covered = (last.js || 0) <= (syncInfo.seenAt || 0) && syncInfo.seenAt > 0;
      if (!covered && last.pc !== myPc) {
        const st = last.v ? await pullChanged(last) : (await pullAll()).st;
        if (st) { ops = mergeOps(st.read, ops); if (st.settingsAt || st.structAt || st.viewAt) meta = { s: settingsOf(st) }; }
      } else if (last.v && last.v[SPLIT.keyMeta] != null && last.v[SPLIT.keyMeta] !== remote.ver[SPLIT.keyMeta]) {
        // 設定が変わっていた
        const r = await call("get", o => source.getProp(syncPage(), SPLIT.keyMeta, o));
        if (r) { remote.ver[SPLIT.keyMeta] = r.version; remote.sent[SPLIT.keyMeta] = JSON.stringify(r.value); meta = r.value; }
      }
      applyOps(ops, meta);
      if (last.pc !== myPc) slog(`別の PC(${last.pc})の書き込みを取り込み(既読の操作 ${Object.keys(ops).length} 件${meta ? "・設定" : ""})`);
      syncInfo.seenAt = Math.max(syncInfo.seenAt || 0, last.at || 0);
      syncInfo.lastSyncAt = Date.now();
      return true;
    }
    // 確かめる: cfr-last だけを読み、前回取り込んだあとの書き込みがあれば取り込む
    function check(force) {
      if (!syncOn()) return Promise.resolve();
      return runSync("確認", async () => {
        // 別のタブがついさっき確かめていれば省く
        const saved = await stateGet(syncKey()).catch(() => null);
        if (!force && saved && saved.page === syncPage() && Date.now() - (saved.lastCheckAt || 0) < 20000) return;
        try {
          const r = await call("check", o => source.getProp(syncPage(), KEY_LAST, o));
          syncInfo.lastCheckAt = Date.now();
          if (!r) {
            // 同期ページが空(作ったばかり・作り直した): このブラウザの内容をすべて書く
            if (s.state.timelines.length || Object.keys(s.state.read).length) { slog("同期ページが空なので、このブラウザの内容を書きます"); markAll(); }
            ok(); return;
          }
          await takeLast(r.value || {}, r.version);
          ok();
        } catch (e) { fail("同期ページを確認できませんでした", e); }
        finally { saveSyncInfo(); }
      });
    }
    // 今すぐ同期: 未送信の分を書いてから、同期ページ全体を読んで取り込む
    s.syncNow = () => {
      if (!syncOn()) return Promise.resolve();
      flushPush();
      return runSync("すべて読み込み", async () => {
        try {
          const { st, empty } = await pullAll();
          let ops = st ? st.read : {};
          if (lastSeen) { ops = mergeOps(ops, unpackRead(lastSeen.j || "")); journal.j = lastSeen.j || ""; journal.js = lastSeen.js || 0; }
          if (st) applySaved(Object.assign({}, st, { read: ops }), true);
          syncInfo.lastSyncAt = syncInfo.lastCheckAt = Date.now();
          syncInfo.seenAt = Math.max(syncInfo.seenAt || 0, (lastSeen && lastSeen.at) || 0);
          if (empty) markAll();
          ok();
        } catch (e) { fail("同期ページを読めませんでした", e); }
        finally { saveSyncInfo(); }
      });
    };
    s.checkRemote = () => check(true);

    // ---- 書く: 数秒ためて、cfr-last(ジャーナル)を1回書く。競合は考えず、版がずれていたら今の内容と合わせて上書きする ----
    let pushTimer = null, firstDirtyAt = 0;
    const pend = { ids: new Set(), meta: false, all: false };   // 同期ページにまだ書いていない既読のページ・設定・すべて
    const readKeysOf = ids => Array.from(new Set(ids.map(id => SPLIT.keyRead(shardOf(id)))));
    function schedulePush(soon) {
      saveSyncInfo();
      const now = Date.now();
      if (!firstDirtyAt) firstDirtyAt = now;
      clearTimeout(pushTimer);
      const wait = soon ? 0 : Math.max(0, Math.min(SYNC.pushDelay, firstDirtyAt + SYNC.pushMaxWait - now));
      pushTimer = setTimeout(flushPush, wait);
      emit("saved");
    }
    function markIds(ids) { if (!syncOn() || !ids.length) return; ids.forEach(id => pend.ids.add(id)); schedulePush(false); }
    // 設定の変更はためずにすぐ書く(設定ページを閉じてほかの PC に移っても届いているように)
    // metaGen: 書いている間にまた設定が変わったとき、書き終わりで未送信の印を消さないための番号
    let metaGen = 0;
    function markMeta() { if (!syncOn()) return; pend.meta = true; metaGen++; schedulePush(true); }
    function markAll() { if (!syncOn()) return; pend.all = true; schedulePush(true); }
    const pendingCount = () => pend.ids.size + (pend.meta ? 1 : 0) + (pend.all ? 1 : 0);
    function propValue(key, shown) {
      if (key === SPLIT.keyMeta) return { f: 3, s: settingsOf(s.state) };
      const i = parseInt(key.slice("cfr-read-".length), 16);
      const read = reduceRead(s.state.read), entries = [];   // このブラウザと同じルールで詰める
      Object.keys(read).forEach(id => { if (shardOf(id) === i) entries.push([id, read[id]]); });
      return packShard(entries, shown).value;
    }
    // 1つの property を書く(内容が同じなら書かない)。版がずれていたら今の版で書き直す
    async function writeProp(key, value) {
      const str = JSON.stringify(value);
      if (remote.sent[key] === str) return;
      if (remote.ver[key] == null && key !== SPLIT.keyMeta && !(value.r || "").length) { remote.sent[key] = str; return; }   // 空のものは作らない
      const page = syncPage();
      let str2 = str;
      try {
        remote.ver[key] = await call("put", o => source.putProp(page, key, value, remote.ver[key] == null ? null : remote.ver[key], o));
      } catch (e) {
        if (![400, 404, 409].includes(e.status)) throw e;
        // 版がずれていた = 別の PC が書いていた。今の内容を読んで合わせてから書く(読み直しは上書きのために必要なので、通信は増えない)
        const cur = await call("get", o => source.getProp(page, key, o));
        if (cur && cur.value) {
          if (key === SPLIT.keyMeta && cur.value.s) applySaved(normalizeState(Object.assign({}, cur.value.s, { read: {} })), true);   // 構成・見え方はそれぞれ新しい方
          else if (key !== SPLIT.keyMeta) applyOps(unpackRead(cur.value.r || ""), null);                                                  // 既読は操作の新しい方
          value = propValue(key, shownIds()); str2 = JSON.stringify(value);
        }
        remote.ver[key] = await call("put", o => source.putProp(page, key, value, cur ? cur.version : null, o));
      }
      remote.sent[key] = str2;
      slog(`書き込み: ${key}(v${remote.ver[key]}・${(utf8Len(str2) / 1024).toFixed(1)}KB・${(s.sync.times.put / 1000).toFixed(1)}秒)`);
    }
    const versions = () => { const v = {}; allKeys().forEach(k => { if (remote.ver[k] != null) v[k] = remote.ver[k]; }); return v; };
    let pushQueued = false;
    function flushPush() {
      clearTimeout(pushTimer); pushTimer = null; firstDirtyAt = 0;
      if (!syncOn() || !pendingCount() || pushQueued) return Promise.resolve();
      pushQueued = true;
      return runSync("書き込み", async () => {
        pushQueued = false;
        const ids = Array.from(pend.ids), doMeta = pend.meta, doAll = pend.all, gen = metaGen;
        const shown = shownIds();
        try {
          const at = Date.now();
          let ops = {};
          ids.forEach(id => { if (s.state.read[id]) ops[id] = s.state.read[id]; });
          let jOps = mergeOps(unpackRead(journal.j || ""), ops), js = journal.js || at;
          // 1) すべて(同期ページが空のとき)・設定
          if (doAll || doMeta) await writeProp(SPLIT.keyMeta, propValue(SPLIT.keyMeta, shown));
          // 2) すべて書くとき、または j が大きくなったときは、16 個の property に書き移して j を空にする
          const moveIds = doAll ? null : (packRead(jOps).length > JMAX ? Object.keys(jOps) : null);
          if (doAll || moveIds) {
            const keys = doAll ? allKeys().filter(k => k !== SPLIT.keyMeta) : readKeysOf(moveIds);
            for (const key of keys) await writeProp(key, propValue(key, shown));
            jOps = {}; js = at;
            slog(doAll ? "このブラウザの内容を同期ページにすべて書きました" : `最近の既読を ${keys.length} 個の property に書き移しました`);
          }
          // 3) cfr-last を書く。版がずれていたら(前回確かめたあとに別の PC が書いていた)、その j と合わせて書き直す
          const make = () => Object.assign({ pc: myPc, at, v: versions() }, fitJournal(jOps, js));
          let other = null;
          try {
            remote.ver[KEY_LAST] = await call("put", o => source.putProp(syncPage(), KEY_LAST, make(), remote.ver[KEY_LAST] == null ? null : remote.ver[KEY_LAST], o));
          } catch (e) {
            if (![400, 404, 409].includes(e.status)) throw e;
            const cur = await call("get", o => source.getProp(syncPage(), KEY_LAST, o));
            if (cur && cur.value) {
              other = cur.value;
              jOps = mergeOps(unpackRead(other.j || ""), jOps);
              js = Math.max(js, other.js || 0);
            }
            remote.ver[KEY_LAST] = await call("put", o => source.putProp(syncPage(), KEY_LAST, make(), cur ? cur.version : null, o));
          }
          const wrote = make();
          // 書けた分を未送信から外す(書いているあいだに付いた既読は残す)
          ids.forEach(id => { const c = s.state.read[id], o = ops[id]; if (!o || !c || (c.t === o.t && c.v === o.v)) pend.ids.delete(id); });
          if (doMeta && gen === metaGen) pend.meta = false;   // 書いている間に変わった設定は、次の書き込みで送る
          if (doAll) pend.all = false;
          // 別の PC の書き込みを、ここで合わせて取り込む
          if (other && other.pc !== myPc && (other.at || 0) > (syncInfo.seenAt || 0)) {
            slog(`書き込みのあいだに別の PC(${other.pc})が書いていたので、合わせて取り込みます`);
            await takeLast(other, null);
          }
          journal.j = wrote.j; journal.js = wrote.js;
          s.storage.lastWriter = { pc: myPc, at };
          syncInfo.seenAt = Math.max(syncInfo.seenAt || 0, at);
          ok();
        } catch (e) { fail("同期ページに書き込めませんでした", e); }
        finally { updateRemoteInfo(); saveSyncInfo(); emit("saved"); }
      });
    }
    // ページを閉じるときは、未送信の既読を cfr-last に keepalive で送っておく(1回の通信。届いたかは次に開いたときに確かめる)
    function flushOnLeave() {
      if (!syncOn() || !source.putKeepalive || remote.ver[KEY_LAST] == null || (!pend.ids.size && !pend.meta)) return;
      // 未送信の設定があれば先に送る(cfr-meta は数KB。cfr-last と合わせても keepalive の上限 64KB に収まる)
      if (pend.meta && remote.ver[SPLIT.keyMeta] != null) {
        const mv = propValue(SPLIT.keyMeta, shownIds());
        if (source.putKeepalive(syncPage(), SPLIT.keyMeta, mv, remote.ver[SPLIT.keyMeta])) {
          remote.ver[SPLIT.keyMeta] += 1;
          remote.sent[SPLIT.keyMeta] = JSON.stringify(mv);
        }
      }
      const ops = {};
      pend.ids.forEach(id => { if (s.state.read[id]) ops[id] = s.state.read[id]; });
      const at = Date.now();
      const value = Object.assign({ pc: myPc, at, v: versions() }, fitJournal(mergeOps(unpackRead(journal.j || ""), ops), journal.js || at));
      if (source.putKeepalive(syncPage(), KEY_LAST, value, remote.ver[KEY_LAST])) {
        remote.ver[KEY_LAST] += 1;   // 届いていればこの版。届いていなければ次の書き込みで版のずれとして直る
        journal.j = value.j; journal.js = value.js;
      }
      saveSyncInfo();   // 未送信の記録は残す(次に開いたときにもう一度書く。同じ内容なので害はない)
    }
    function updateRemoteInfo() {
      s.storage.props = allKeys().map(key => {
        const str = remote.sent[key] || "";
        let count = 0;
        if (key !== SPLIT.keyMeta && str) { try { const r = JSON.parse(str).r || ""; count = r ? r.split(",").length : 0; } catch (e) {} }
        return { key, version: remote.ver[key] || null, bytes: utf8Len(str), count };
      });
    }
    s.markDirtyRead = ids => markIds(ids);
    // 以前の保存先(設定ページ)に残った content property を消す(1つずつ順番に)
    s.cleanOldProps = () => {
      if (!opts.settingsPage || opts.settingsPage === syncPage() || !source.deleteProp) return Promise.resolve(0);
      return runSync("古い property の削除", async () => {
        let n = 0;
        for (const k of allKeys().concat([KEY_LAST])) { if (await call("delete", o => source.deleteProp(opts.settingsPage, k, o))) n++; }
        slog(`設定ページの古い property を ${n} 個消しました`);
        return n;
      });
    };
    s.pushAll = markAll;
    s.flushPush = flushPush;

    // 1つの property に入る大きさに詰める(入りきらないときは、表示されていないページ → 古い記録の順に落とす)
    function packShard(entries, shown) {
      const pri = id => shown.has(id) ? 1 : 0;
      entries.sort((a, b) => (pri(b[0]) - pri(a[0])) || ((b[1].t || 0) - (a[1].t || 0)));
      const parts = [], kept = {};
      let len = 0, dropped = 0;
      for (const [id, r] of entries) {
        const one = packRead({ [id]: r });
        if (len + one.length + 1 > SPLIT.maxChars) { dropped++; continue; }
        parts.push(one); len += one.length + 1; kept[id] = r;
      }
      return { value: { r: parts.join(",") }, kept, dropped };
    }
    function shownIds() {
      const set = new Set();
      Object.keys(s.cache).forEach(id => (s.cache[id] || []).forEach(p => set.add(p.id)));
      return set;
    }
    // 減らす: 意味のなくなった既読の記録を落とす(このブラウザと同期ページで同じルール)
    function reduceRead(read) {
      const now = Date.now(), day = 86400000, shown = shownIds();
      const out = {};
      Object.keys(read).forEach(id => {
        const r = read[id], age = now - (r.t || 0);
        if (age > opts.pruneDays * day) return;                                   // とても古い
        if ((r.v || 0) === 0 && age > PROP.tombDays * day) return;                // 「未読に戻した」記録は数日で十分
        if (!shown.has(id) && age > (opts.days + PROP.keepDays) * day) return;    // 表示期間の外のページで、読んだのも前
        out[id] = r;
      });
      return out;
    }
    // このブラウザに保存する形。同期ページと同じルールで残す(減らす+16 に振り分けて1つ 30KB 相当まで)
    function keepLikeProps(read) {
      const shown = shownIds(), reduced = reduceRead(read);
      const buckets = Array.from({ length: SPLIT.shards }, () => []);
      Object.keys(reduced).forEach(id => buckets[shardOf(id)].push([id, reduced[id]]));
      const kept = {};
      let dropped = 0;
      buckets.forEach(b => { const pk = packShard(b, shown); Object.assign(kept, pk.kept); dropped += pk.dropped; });
      s.storage.dropped = dropped;
      return kept;
    }
    function packState(st) {
      const read = keepLikeProps(st.read);
      const value = { f: 2, s: settingsOf(st), r: packRead(read) };
      return { value, read, bytes: utf8Len(JSON.stringify(value)), count: Object.keys(read).length };
    }
    async function saveLocal() {
      const packAt = Date.now();
      let pk = null, merged = null;
      await stateUpdate(stateKey(), cur => {
        const theirs = recordState(cur);
        merged = theirs ? mergeStates(s.state, theirs) : s.state;   // 別のタブの既読と設定も合わせる
        pk = packState(merged);
        return { user: s.user && s.user.username, savedAt: Date.now(), value: pk.value };
      });
      // 保存した内容(別のタブの既読を含む)に合わせる。保存の途中に付けた既読は残す
      const cur = s.state.read, next = Object.assign({}, pk.read);
      Object.keys(cur).forEach(id => { if ((cur[id].t || 0) >= packAt) next[id] = cur[id]; });
      s.state.read = next;
      s.storage.bytes = pk.bytes; s.storage.count = pk.count;
      // 別のタブで変えた設定の方が新しければ、このタブにも反映する(知らせを受け取れなかったタブでも)
      if (merged && (structSig(merged) !== structSig(s.state) || viewSig(merged) !== viewSig(s.state))) applySaved(Object.assign({}, merged, { read: {} }), false);
    }

    // グループの設定。構成と見え方のそれぞれで、変わったら変更時刻を記録し、同期ページにも書く
    let lastStruct = null, lastView = null;
    const rememberSettings = st => { lastStruct = structSig(st); lastView = viewSig(st); };
    async function flush() {
      saveTimer = null;
      const ss = structSig(s.state), vs = viewSig(s.state), now = Date.now();
      let changed = false;
      if (lastStruct !== null && ss !== lastStruct) { s.state.structAt = now; changed = true; }
      if (lastView !== null && vs !== lastView) { s.state.viewAt = now; changed = true; }
      if (changed) { s.state.settingsAt = now; markMeta(); }
      lastStruct = ss; lastView = vs;
      try {
        await saveLocal();
        s.saveError = null;
        if (channel) channel.postMessage({ key: stateKey(), from: tabId });
      } catch (e) {
        s.saveError = e.message;
      }
      emit("saved");
    }

    // 別のタブで保存されたら、このブラウザの保存を読み直す
    async function reloadSaved() {
      const saved = await loadLocal().catch(() => null);
      if (!saved) return;
      applySaved(saved, false);
    }
    // 取り込む: 既読は操作の新しい方、グループの設定は後から変更した方。save なら合わせた結果をこのブラウザに保存する
    function applySaved(saved, save) {
      const next = mergeStates(s.state, saved);
      const before = {};
      s.state.timelines.forEach(t => { before[t.id] = sigOf(t, opts.days); });
      s.state = next;
      rememberSettings(next);
      emit("state");
      // 条件が変わった・増えたグループだけ取り直す(取得を始める前なら、あとの全体の取得に任せる)
      if (fetchStarted) s.state.timelines.forEach(t => { if (before[t.id] !== sigOf(t, opts.days)) enqueue(t, false, true); });
      if (save) scheduleSave();
    }
    s.reloadSaved = reloadSaved;
    function listenOtherTabs() {
      // 画面に戻ったときは、このブラウザの保存を読み直す(別のタブで変えた設定・既読を、知らせを受け取れなかったときも反映)
      let lastReload = 0;
      const reloadOnReturn = () => {
        if (document.visibilityState === "hidden" || Date.now() - lastReload < 2000) return;
        lastReload = Date.now();
        reloadSaved();
      };
      document.addEventListener("visibilitychange", reloadOnReturn);
      window.addEventListener("focus", reloadOnReturn);
      window.addEventListener("pageshow", e => { if (e.persisted) reloadOnReturn(); });
      if (syncOn()) {
        // 離れるときは未送信の分を書き始める。しばらくして戻ったときは、最後に書いた PC を確かめる
        const onVis = () => {
          if (document.visibilityState === "hidden") { flushLocalNow(); markShown(); flushPush(); return; }
          if (Date.now() - (syncInfo.lastCheckAt || 0) >= SYNC.recheckAfter) check();
          markShown();
        };
        // 開いて見ている間も、ときどき確かめる(見えていないときは通信しない)
        setInterval(() => {
          if (document.visibilityState === "hidden") return;
          if (Date.now() - (syncInfo.lastCheckAt || 0) >= SYNC.pollEvery - 1000) check();
        }, SYNC.pollEvery);
        document.addEventListener("visibilitychange", onVis);
        window.addEventListener("pagehide", () => { flushLocalNow(); flushOnLeave(); markShown(); });
      }
      if (!syncOn()) {
        window.addEventListener("pagehide", flushLocalNow);
        document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushLocalNow(); });
      }
      if (channel || typeof BroadcastChannel !== "function") return;
      try { channel = new BroadcastChannel("cfr-state"); } catch (e) { return; }
      channel.onmessage = ev => {
        const m = ev.data || {};
        if (m.key !== stateKey() || m.from === tabId) return;
        if (m.type === "full") { if (fetchStarted) s.fetchAll(true); return; }
        reloadSaved();
      };
    }

    // 別の PC・ブラウザへ移すための書き出しと読み込み
    s.exportState = () => JSON.stringify({ app: "confluence-feed-reader", version: CFR.version, exportedAt: new Date().toISOString(), state: s.state });
    s.importState = (text) => {
      let obj;
      try { obj = JSON.parse(text); } catch (e) { throw new Error("内容を読み取れませんでした。書き出したファイルの中身をそのまま使ってください"); }
      const raw = obj && obj.state ? obj.state : obj;
      if (!raw || !Array.isArray(raw.timelines)) throw new Error("Feed Reader の書き出しではないようです");
      const next = normalizeState(raw);
      next.read = mergeRead(s.state.read, next.read);   // 既読はこのブラウザの分と合わせる
      const before = {};
      s.state.timelines.forEach(t => { before[t.id] = sigOf(t, opts.days); });
      s.state = next;
      scheduleSave(); s.pushAll(); emit("state");
      s.state.timelines.forEach(t => { if (before[t.id] !== sigOf(t, opts.days)) enqueue(t, false, true); });
      return { timelines: next.timelines.length, read: Object.keys(next.read).length };
    };

    s.flush = flush;
    return s;
  }

  // ==========================================================================
  // styles (Shadow DOM 内のみ)
  // ==========================================================================
  const CSS = `
  :host { all: initial; display: block; width: 100%; box-sizing: border-box; }
  .root {
    --bg: #FFFFFF; --surface: #F5F7FA; --surface-2: #ECEFF4; --line: #DCE1E9; --line-soft: #E9EDF2;
    --text: #18202E; --text-sub: #5C6779; --text-faint: #8A94A6;
    --accent: #2457D6; --accent-ink: #FFFFFF; --accent-soft: #E6EDFC;
    --unread: #DD7A00; --unread-soft: #FFF5E6; --updated: #6A4BD8; --updated-soft: #EFEBFD;
    --danger: #C9372C; --danger-soft: #FDECEA; --ok: #1F845A;
    --k-s: #2457D6; --k-se: #0E8A7E; --k-e: #8B4AC9; --k-l: #B5582B; --k-all: #5C6779;
    --shadow: 0 1px 2px rgba(24,32,46,.06), 0 2px 8px rgba(24,32,46,.05);
    --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", Meiryo, sans-serif;
    --mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
    font-family: var(--font); font-size: 13px; line-height: 1.5; color: var(--text);
    -webkit-font-smoothing: antialiased;
  }
  .root.dark {
    --bg: #151A23; --surface: #1B212C; --surface-2: #242B38; --line: #313A4A; --line-soft: #283040;
    --text: #E6EAF1; --text-sub: #A0AABB; --text-faint: #6E7889;
    --accent: #7EA2FF; --accent-ink: #0E1420; --accent-soft: #22304F;
    --unread: #F2A541; --unread-soft: #2A2316; --updated: #A98CFF; --updated-soft: #2A2442;
    --danger: #FF8A80; --danger-soft: #3A1F1E; --ok: #5FD3A1;
    --k-s: #7EA2FF; --k-se: #4FD1C1; --k-e: #C49BFF; --k-l: #F0A27A; --k-all: #A0AABB;
    --shadow: 0 1px 2px rgba(0,0,0,.3);
    color-scheme: dark;
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  button, input, select { font: inherit; color: inherit; }
  button {
    font-size: 12px; padding: 5px 10px; border-radius: 5px; border: 1px solid var(--line);
    background: var(--bg); color: var(--text); cursor: pointer; white-space: nowrap;
  }
  button:hover { background: var(--surface-2); }
  button:focus-visible, input:focus-visible, a:focus-visible, [tabindex]:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }
  button.primary:hover { filter: brightness(1.08); background: var(--accent); }
  button.ghost { border-color: transparent; background: transparent; color: var(--text-sub); }
  button.ghost:hover { background: var(--surface-2); color: var(--text); }
  button.danger { color: var(--danger); }
  button:disabled { opacity: .45; cursor: default; }
  .icon-btn { padding: 4px 7px; line-height: 1; font-size: 13px; }
  .kind { display: inline-flex; align-items: center; gap: 4px; font-size: 10.5px; font-weight: 600; letter-spacing: .02em; color: var(--text-sub); }
  .kind::before { content: ""; width: 7px; height: 7px; border-radius: 2px; background: var(--k-all); }
  .kind.s::before { background: var(--k-s); } .kind.se::before { background: var(--k-se); } .kind.e::before { background: var(--k-e); } .kind.l::before { background: var(--k-l); }
  .num { font-family: var(--mono); font-variant-numeric: tabular-nums; }
  .state-msg { padding: 32px 16px; text-align: center; color: var(--text-sub); font-size: 12.5px; }
  .state-msg.error { color: var(--danger); }
  .toast {
    position: fixed; left: 0; right: 0; margin-inline: auto; width: max-content; bottom: calc(20px + env(safe-area-inset-bottom, 0px));
    background: var(--text); color: var(--bg); padding: 8px 12px; border-radius: 6px; font-size: 12px;
    display: flex; align-items: center; gap: 12px; box-shadow: 0 6px 18px rgba(0,0,0,.22); z-index: 5; max-width: calc(100% - 24px);
  }
  .toast button { background: transparent; border: none; color: inherit; font-weight: 700; text-decoration: underline; padding: 0; }

  /* ---------------- board ---------------- */
  .board { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; position: relative; overflow: hidden; }
  .bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border-bottom: 1px solid var(--line); background: var(--bg); }
  .bar .ttl { font-weight: 700; font-size: 14px; }
  .bar .total { font-size: 12px; color: var(--text-sub); }
  .bar .total b { color: var(--unread); font-weight: 700; }
  .bar .spacer { flex: 1; }
  .bar .stamp { font-size: 11px; color: var(--text-faint); }
  .bar .save-err { font-size: 11px; color: var(--danger); }
  .bar[hidden] { display: none; }
  .bar.stuck { position: fixed; z-index: 20; box-sizing: border-box; margin: 0; background: var(--surface); border: 1px solid var(--line); border-radius: 0 0 var(--r-md, 8px) var(--r-md, 8px); box-shadow: 0 6px 18px -8px rgba(15,23,42,.28); }
  .bar-spacer[hidden] { display: none; }
  .sync-status { font-size: 12px; color: var(--text-sub); line-height: 1.7; }
  .sync-status b.num { color: var(--text); }
  .file-btn { display: inline-flex; align-items: center; cursor: pointer; font-size: 12px; padding: 5px 10px; border: 1px solid var(--line); border-radius: var(--r-sm, 6px); background: var(--bg); color: var(--text); }
  .file-btn:hover { border-color: var(--text-faint); }
  .file-btn:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
  textarea.text { resize: vertical; min-height: 38px; font-family: var(--mono, monospace); font-size: 11.5px; }
  .more-cards { padding: 8px 8px 12px; display: flex; justify-content: center; }
  .more-cards button { font-size: 11.5px; color: var(--text-sub); background: transparent; border: 1px dashed var(--line); border-radius: var(--r-sm, 6px); padding: 5px 12px; cursor: pointer; }
  .more-cards button:hover { color: var(--text); border-color: var(--text-faint); }
  .search { position: relative; display: inline-flex; align-items: center; flex: 0 1 260px; min-width: 150px; }
  .search > svg { position: absolute; left: 10px; width: 14px; height: 14px; color: var(--text-faint); pointer-events: none; }
  .search-in { width: 100%; font: inherit; font-size: 12.5px; color: var(--text); background: var(--surface-2); border: 1px solid transparent; border-radius: var(--r-sm, 6px); padding: 6px 28px 6px 30px; outline: none; transition: border-color .15s, background-color .15s, box-shadow .15s; -webkit-appearance: none; appearance: none; }
  .search-in::-webkit-search-cancel-button { display: none; }
  .search-in::placeholder { color: var(--text-faint); }
  .search-in:hover { border-color: var(--line); }
  .search-in:focus { background: var(--bg); border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent); }
  .search-clear { position: absolute; right: 4px; width: 22px; height: 22px; padding: 0; border: none; border-radius: 50%; background: transparent; color: var(--text-faint); font-size: 14px; line-height: 1; display: inline-grid; place-items: center; cursor: pointer; }
  .search-clear:hover { background: var(--line-soft); color: var(--text); }
  .search-clear[hidden] { display: none; }
  .hide-empty { display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 12px; color: var(--text-sub); background: transparent; border: 1px solid var(--line); border-radius: 999px; padding: 4px 11px 4px 8px; cursor: pointer; white-space: nowrap; }
  .hide-empty:hover { color: var(--text); border-color: var(--text-faint); }
  .hide-empty svg { width: 14px; height: 14px; flex-shrink: 0; }
  .hide-empty .eye-off { display: none; }
  .hide-empty[aria-pressed="true"] { color: var(--accent); border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--bg)); font-weight: 700; }
  .hide-empty[aria-pressed="true"] .eye-on { display: none; }
  .hide-empty[aria-pressed="true"] .eye-off { display: inline; }
  .all-hidden { padding: 40px 16px; text-align: center; color: var(--text-sub); font-size: 13px; line-height: 1.8; }
  .all-hidden b { display: block; color: var(--text); font-size: 14px; }
  .rows:focus { outline: none; }
  .card.viewing { outline: 2px solid var(--accent); outline-offset: -2px; }
  .cat-tabs { flex-basis: 100%; display: flex; align-items: flex-end; gap: 8px; margin: 2px -12px -10px; padding: 0 12px; border-top: 1px solid var(--line-soft, var(--line)); min-width: 0; }
  .cat-tabs[hidden] { display: none; }
  .home-links { flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: -2px; min-width: 0; }
  .home-links[hidden] { display: none; }
  .card .meta.by { margin-top: 2px; color: var(--accent); }
  /* ---- 変更点の一覧 ---- */
  .digest { padding: 12px 16px 24px; outline: none; }
  .digest[hidden], .rows[hidden] { display: none; }
  .dg-top { display: flex; align-items: center; gap: 10px; max-width: 960px; margin: 2px auto 12px; font-size: 12.5px; color: var(--text-sub); }
  .dg-top b { font-size: 15px; color: var(--text); }
  .dg-top .spacer { flex: 1; }
  .ghost-btn { font: inherit; font-size: 12px; color: var(--text-sub); background: transparent; border: 1px solid var(--line); border-radius: var(--r-sm, 6px); padding: 4px 10px; cursor: pointer; }
  .ghost-btn:hover { color: var(--text); border-color: var(--text-faint); }
  .dg-list { display: flex; flex-direction: column; gap: 12px; max-width: 960px; margin: 0 auto; }
  .dg-item { position: relative; border: 1px solid var(--line); border-radius: var(--r-md, 8px); background: var(--surface); padding: 14px 18px 12px; }
  .dg-item.read { opacity: .55; }
  .dg-item.viewing { outline: 2px solid var(--accent); outline-offset: -2px; }
  .dg-head { display: flex; align-items: center; gap: 8px; min-height: 26px; }
  .dg-head .prio { margin: 0; }
  .dg-time { margin-left: auto; font-size: 12px; color: var(--text-faint); white-space: nowrap; }
  .dg-head .mark { position: static; }
  .dg-title { display: block; margin: 6px 0 3px; font-size: 16px; font-weight: 700; line-height: 1.45; color: var(--text); text-decoration: none; }
  .dg-title:hover { color: var(--accent); text-decoration: underline; }
  .dg-title mark, .dg-sub mark { background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; border-radius: 3px; padding: 0 1px; }
  .dg-sub { font-size: 11.5px; color: var(--text-sub); }
  .dg-body { margin-top: 6px; }
  .dg-path { margin: 12px 0 6px; font-size: 12.5px; color: var(--text-sub); }
  .dg-line { margin: 6px 0; padding: 8px 12px; border-radius: 8px; font-size: 13.5px; line-height: 1.65; overflow-wrap: anywhere; }
  .dg-line.del { color: var(--danger); background: color-mix(in srgb, var(--danger) 10%, transparent); }
  .dg-line.del s { text-decoration-thickness: 1.5px; }
  .dg-line.add { color: var(--ok); background: color-mix(in srgb, var(--ok) 11%, transparent); }
  .dg-line.mod { color: var(--text); background: var(--surface-2); }
  .dg-line.mod del { color: var(--danger); background: color-mix(in srgb, var(--danger) 14%, transparent); text-decoration: line-through; text-decoration-thickness: 1.5px; border-radius: 3px; padding: 0 2px; }
  .dg-line.mod ins { color: var(--ok); background: color-mix(in srgb, var(--ok) 16%, transparent); text-decoration: none; font-weight: 700; border-radius: 3px; padding: 0 2px; }
  .dg-line.new { color: var(--text-sub); background: var(--surface-2); }
  .dg-tag { display: inline-block; margin-right: 6px; padding: 0 5px; font-size: 10px; font-weight: 700; line-height: 16px; border: 1px solid currentColor; border-radius: 4px; opacity: .75; vertical-align: 1px; }
  .dg-note { margin-top: 8px; padding: 6px 10px; font-size: 12.5px; color: var(--text); border-left: 3px solid var(--accent); background: color-mix(in srgb, var(--accent) 7%, transparent); border-radius: 0 6px 6px 0; }
  .dg-note-by { margin-left: 8px; font-size: 11px; color: var(--text-faint); }
  .dg-msg { display: flex; align-items: center; gap: 8px; margin: 8px 0 2px; font-size: 12.5px; color: var(--text-sub); }
  .dg-msg.err { color: var(--danger); }
  .dg-msg .spin { width: 12px; height: 12px; }
  .link-btn { font: inherit; color: var(--accent); background: none; border: none; padding: 0; cursor: pointer; text-decoration: underline; }
  /* 更新のカードの変更点(列は狭いので小さく。押せる部分はカード全体のリンクより上に出す) */
  .card .cd { margin-top: 5px; display: flex; flex-direction: column; gap: 3px; font-size: 11.5px; line-height: 1.5; }
  .cd-path { font-size: 10.5px; color: var(--text-faint); margin-top: 1px; }
  .cd-line { display: block; padding: 3px 7px; border-radius: 5px; overflow-wrap: anywhere; }
  .card .cd:not(.open) .cd-line { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .cd-line.mod { color: var(--text); background: var(--surface-2); }
  .cd-line.mod del { color: var(--danger); background: color-mix(in srgb, var(--danger) 13%, transparent); text-decoration: line-through; text-decoration-thickness: 1.5px; border-radius: 3px; padding: 0 2px; margin-right: 2px; }
  .cd-line.mod ins { color: var(--ok); background: color-mix(in srgb, var(--ok) 15%, transparent); text-decoration: none; font-weight: 700; border-radius: 3px; padding: 0 2px; }
  .cd-line.del { color: var(--danger); background: color-mix(in srgb, var(--danger) 9%, transparent); }
  .cd-line.add { color: var(--ok); background: color-mix(in srgb, var(--ok) 10%, transparent); }
  .cd-line .dg-tag { font-size: 9.5px; line-height: 14px; margin-right: 4px; }
  .cd-msg { color: var(--text-faint); font-size: 11px; }
  .cd-more { position: relative; z-index: 1; align-self: flex-start; font: inherit; font-size: 11px; color: var(--accent); background: transparent; border: none; padding: 1px 0; cursor: pointer; }
  .cd-more:hover { text-decoration: underline; }
  .dg-outline { margin: 6px 0; font-size: 12.5px; line-height: 1.7; color: var(--text-sub); }
  .dg-more { margin-top: 4px; font: inherit; font-size: 12px; color: var(--accent); background: transparent; border: none; padding: 4px 0; cursor: pointer; }
  .dg-more:hover { text-decoration: underline; }
  .card .prio { display: block; width: fit-content; margin: 0 0 5px; font-size: 10.5px; font-weight: 700; line-height: 1; padding: 4px 8px; border-radius: 999px; color: var(--danger, #d93025); background: color-mix(in srgb, var(--danger, #d93025) 14%, transparent); }
  .imp-chip { display: inline-flex; align-items: center; gap: 4px; padding-right: 4px; cursor: default; }
  .imp-x { border: none; background: transparent; color: var(--text-faint); font-size: 14px; line-height: 1; padding: 0 4px; border-radius: 50%; cursor: pointer; }
  .imp-x:hover { color: var(--danger, #d93025); background: var(--line-soft); }
  .card .meta.by svg { width: 11px; height: 11px; flex-shrink: 0; align-self: center; }
  /* 目立つボタン: アクセント色の淡い塗り+太字。押すと濃い塗りに(transform は使わない。文字がにじむため) */
  .home-link { display: inline-flex; align-items: center; gap: 6px; max-width: 240px; font-size: 12.5px; font-weight: 700; line-height: 1.4; color: var(--accent); text-decoration: none; padding: 6px 12px 6px 10px; border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent); border-radius: var(--r-sm, 6px); background: color-mix(in srgb, var(--accent) 12%, var(--bg)); white-space: nowrap; box-shadow: 0 1px 2px rgba(15,23,42,.08); transition: background-color .15s, color .15s, border-color .15s, box-shadow .15s; }
  .home-link span { overflow: hidden; text-overflow: ellipsis; }
  .home-link svg { width: 14px; height: 14px; flex-shrink: 0; color: currentColor; }
  .home-link:hover { color: #fff; background: var(--accent); border-color: var(--accent); box-shadow: 0 3px 10px -3px color-mix(in srgb, var(--accent) 60%, transparent); }
  .home-link:active { box-shadow: none; }
  .home-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .link-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .link-row .text.l-text { flex: 0 1 180px; min-width: 120px; }
  .link-row .text.l-url { flex: 1; min-width: 200px; }
  .link-row .ord { display: flex; gap: 2px; }
  .link-list { display: flex; flex-direction: column; gap: 6px; }
  .tab-list { display: flex; gap: 2px; overflow-x: auto; scrollbar-width: thin; flex: 1; min-width: 0; }
  .cat-tab { display: inline-flex; align-items: center; gap: 6px; border: none; background: transparent; color: var(--text-sub); font: inherit; font-size: 13px; padding: 9px 12px 8px; white-space: nowrap; cursor: pointer; position: relative; border-radius: var(--r-sm, 6px) var(--r-sm, 6px) 0 0; }
  .cat-tab:hover:not(:disabled) { color: var(--text); background: var(--surface-2); }
  .cat-tab[aria-selected="true"] { color: var(--text); font-weight: 700; }
  .cat-tab[aria-selected="true"]::after { content: ""; position: absolute; left: 8px; right: 8px; bottom: 0; height: 2.5px; border-radius: 2px; background: var(--accent); }
  .cat-tab.none:not([aria-selected="true"]) .tab-name { color: var(--text-faint); }
  .cat-tab:disabled { cursor: default; opacity: .38; }
  .cat-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .cat-tab .col-count { font-size: 11px; }
  .tab-hits { font: 600 11px var(--mono, monospace); color: var(--text-sub); background: var(--surface-2); border-radius: 999px; padding: 0 6px; }
  .tab-busy { width: 10px; height: 10px; border-radius: 50%; border: 2px solid var(--line); border-top-color: var(--accent); animation: cfr-spin .8s linear infinite; }
  .cat-tabs > .mark.all { margin-bottom: 6px; }
  .all-hidden button { margin-top: 12px; }
  .bar .hits { font-size: 12px; color: var(--text-sub); white-space: nowrap; }
  .bar .hits .num { color: var(--accent); font-weight: 700; }
  .card .meta mark { background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; border-radius: 3px; padding: 0 1px; }
  .card a mark { background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; border-radius: 3px; padding: 0 1px; }
  .cols { display: flex; gap: 10px; padding: 10px; overflow-x: auto; scroll-snap-type: x proximity; align-items: stretch; }

  .row + .row { border-top: 1px solid var(--line); }
  .row-head { display: flex; align-items: center; gap: 10px; padding: 10px 12px 0; flex-wrap: wrap; }
  .row-toggle {
    display: inline-flex; align-items: center; gap: 8px; border: none; background: transparent; padding: 2px 4px 2px 0;
    font-size: 14px; font-weight: 700; color: var(--text);
  }
  .row-toggle:hover { background: transparent; color: var(--accent); }
  .row-toggle .caret { display: inline-block; width: 12px; color: var(--text-faint); font-size: 10px; transition: transform .15s; }
  .row.collapsed .row-toggle .caret { transform: rotate(-90deg); }
  .row-meta { font-size: 12px; color: var(--text-sub); }
  .row-meta b { color: var(--unread); }
  .row-meta b.zero { color: var(--text-faint); font-weight: 500; }
  .row-head .spacer { flex: 1; }
  .row.loose .row-toggle { color: var(--text-sub); }
  .row.collapsed .cols { display: none; }
  .row.collapsed { padding-bottom: 10px; }
  .row-empty { padding: 14px 12px 16px; font-size: 12px; color: var(--text-faint); }

  /* 取得状態 */
  .spin {
    width: 12px; height: 12px; border-radius: 50%; display: inline-block; flex-shrink: 0;
    border: 2px solid var(--line); border-top-color: var(--accent); animation: cfr-spin .8s linear infinite;
  }
  .spin.wait { border-top-color: var(--text-faint); animation-duration: 2.4s; }
  @keyframes cfr-spin { to { transform: rotate(360deg); } }
  .status { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 500; color: var(--text-sub); white-space: nowrap; }
  .status.wait { color: var(--text-faint); }
  .status.err { color: var(--danger); font-weight: 700; }
  .col.busy .col-head { background: var(--bg); }
  .skel-card { display: grid; grid-template-columns: 8px 1fr; gap: 9px; padding: 12px 11px; border-bottom: 1px solid var(--line-soft); }
  .skel { height: 10px; border-radius: 4px; background: var(--surface-2); animation: cfr-pulse 1.4s ease-in-out infinite; }
  .skel.t { height: 12px; width: 88%; margin-bottom: 7px; }
  .skel.m { width: 52%; }
  .skel-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--surface-2); margin-top: 3px; }
  @keyframes cfr-pulse { 50% { opacity: .45; } }
  .more { display: flex; align-items: center; justify-content: center; gap: 6px; padding: 10px; font-size: 11px; color: var(--text-sub); border-top: 1px dashed var(--line); }
  .note-line { padding: 8px 11px; font-size: 11px; color: var(--text-faint); border-top: 1px solid var(--line-soft); }
  .note-line.limit { text-align: center; }
  .note-line.err { color: var(--danger); background: var(--danger-soft); }
  @media (prefers-reduced-motion: reduce) {
    .spin { animation: none; border-right-color: var(--accent); }
    .spin.wait { border-right-color: var(--text-faint); }
    .skel { animation: none; }
  }
  @media (prefers-reduced-motion: reduce) { .row-toggle .caret { transition: none; } }
  .col {
    flex: 0 0 var(--col-w, 300px); width: var(--col-w, 300px); max-width: calc(100vw - 64px); display: flex; flex-direction: column; min-height: 0;
    background: var(--bg); border: 1px solid var(--line); border-radius: 7px; scroll-snap-align: start; box-shadow: var(--shadow);
  }
  .col-head { padding: 9px 10px 8px; border-bottom: 1px solid var(--line-soft); display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 8px; align-items: center; border-radius: 7px 7px 0 0; }
  .col-name { font-weight: 700; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .col-count { font-size: 12px; font-weight: 700; color: var(--unread); text-align: right; }
  .col-count.zero { color: var(--text-faint); font-weight: 500; }
  .col-count.upd { color: var(--updated); }
  .col-counts { display: inline-flex; gap: 4px; align-items: center; }

  .col-tools { display: flex; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--line-soft); align-items: center; }
  .seg { display: inline-flex; border: 1px solid var(--line); border-radius: 5px; overflow: hidden; }
  .seg button { border: none; border-radius: 0; padding: 3px 8px; font-size: 11px; background: transparent; color: var(--text-sub); }
  .seg button[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); font-weight: 700; }
  .seg button.vdot { display: inline-grid; place-items: center; padding-left: 7px; padding-right: 7px; }
  .vdot i { display: block; width: 8px; height: 8px; border-radius: 50%; opacity: .55; transition: opacity .12s, box-shadow .12s; }
  .vdot.new i { background: var(--unread); }
  .vdot.upd i { background: var(--updated); }
  .vdot:hover i, .vdot[aria-pressed="true"] i { opacity: 1; }
  .vdot.new[aria-pressed="true"] i { box-shadow: 0 0 0 3px color-mix(in srgb, var(--unread) 24%, transparent); }
  .vdot.upd[aria-pressed="true"] i { box-shadow: 0 0 0 3px color-mix(in srgb, var(--updated) 24%, transparent); }
  .col-tools .spacer { flex: 1; }
  .col-body { overflow-y: auto; flex: 1; min-height: 0; outline: none; }
  .card { display: grid; grid-template-columns: 8px minmax(0, 1fr) auto; gap: 9px; padding: 10px 8px 10px 11px; border-bottom: 1px solid var(--line-soft); }
  .mark {
    width: 20px; height: 20px; padding: 0; border-radius: 50%; display: inline-grid; place-items: center; flex-shrink: 0;
    border: 1px solid transparent; background: transparent; color: var(--text-faint); margin-top: 0;
  }
  .mark svg { width: 11px; height: 11px; }
  .mark.all { color: var(--text-sub); border-color: var(--line); background: var(--bg); }
  .mark.all[data-act^="refresh"]:hover { color: var(--accent) !important; border-color: var(--accent) !important; }
  .mark.all:disabled { opacity: .35; }
  .mark.all:disabled:hover { color: var(--text-sub) !important; border-color: var(--line) !important; }
  .card.unread .mark, .card.updated .mark { color: var(--text-sub); border-color: var(--line); background: var(--bg); }
  .mark:hover { color: var(--ok) !important; border-color: var(--ok) !important; background: var(--bg); }
  .mark.undo:hover { color: var(--unread) !important; border-color: var(--unread) !important; }
  .card.read .mark { opacity: 0; }
  .card.read:hover .mark, .card.read .mark:focus-visible { opacity: 1; }
  @media (hover: none) { .card.read .mark { opacity: .55; } }
  .card:last-child { border-bottom: none; }
  .kind-ic { display: inline-flex; width: 14px; height: 14px; margin-right: 5px; vertical-align: -2px; color: var(--text-faint); }
  .kind-ic svg { width: 14px; height: 14px; }
  .kind-ic.comment { color: var(--text-sub); }
  .excerpt { font-size: 12px; color: var(--text-sub); margin-top: 3px; line-height: 1.45; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .card.unread { background: var(--unread-soft); }
  .card.updated { background: var(--updated-soft); }
  .dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 6px; background: transparent; }
  .card.unread .dot { background: var(--unread); }
  .card.updated .dot { background: var(--updated); }
  .card a { color: var(--text); text-decoration: none; font-size: 13px; line-height: 1.45; word-break: break-word; }
  .card.unread a, .card.updated a { font-weight: 700; }
  .card.read a { color: var(--text-sub); }
  .card a:hover { color: var(--accent); text-decoration: underline; }
  /* カード全体をリンクにする(チェックボタンだけは別に押せる)。中クリック・新しいタブで開くもそのまま使える */
  .card { position: relative; cursor: pointer; }
  .card a::after { content: ""; position: absolute; inset: 0; border-radius: inherit; z-index: 0; }
  .card a:focus-visible { outline: none; }
  .card a:focus-visible::after { outline: 2px solid var(--accent); outline-offset: -2px; }
  .card .mark { position: relative; z-index: 1; }
  .card:hover a { color: var(--accent); }
  .col.scrolling .card { pointer-events: none; }
  .meta { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; margin-top: 4px; font-size: 11px; color: var(--text-sub); }
  .chip { font-size: 10.5px; padding: 0 6px; border-radius: 3px; background: var(--surface-2); color: var(--text-sub); line-height: 18px; }
  .chip.space { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
  .chip.upd { background: transparent; color: var(--updated); font-weight: 700; padding: 0; }
  .col-foot { padding: 8px; border-top: 1px solid var(--line-soft); font-size: 11px; color: var(--text-faint); text-align: center; }
  .empty-board { padding: 48px 16px; text-align: center; color: var(--text-sub); }
  .empty-board b { display: block; color: var(--text); font-size: 14px; margin-bottom: 6px; }

  /* ---------------- settings ---------------- */
  .settings { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; position: relative; overflow: hidden; }
  .settings .bar { background: var(--surface); }
  .set-grid { display: grid; grid-template-columns: minmax(220px, 280px) 1fr; min-height: 420px; }
  @container cfr (max-width: 640px) { .set-grid { grid-template-columns: 1fr; } .tl-list { border-right: none !important; border-bottom: 1px solid var(--line); } }
  .tl-list { border-right: 1px solid var(--line); padding: 8px; display: flex; flex-direction: column; gap: 4px; background: var(--surface); }
  .tl-item {
    display: grid; grid-template-columns: 1fr auto; gap: 2px 6px; padding: 8px 9px; border-radius: 6px; cursor: pointer;
    border: 1px solid transparent; text-align: left; background: transparent; width: 100%; white-space: normal;
  }
  .tl-item:hover { background: var(--surface-2); }
  .tl-item[aria-current="true"] { background: var(--bg); border-color: var(--accent); box-shadow: var(--shadow); }
  .tl-item .n { font-weight: 700; font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tl-item .d { grid-column: 1 / -1; font-size: 11px; color: var(--text-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tl-item .ord { display: flex; gap: 2px; }
  .tl-item .ord button { padding: 0 5px; font-size: 11px; line-height: 18px; border-color: transparent; background: transparent; color: var(--text-faint); }
  .tl-item .ord button:hover { color: var(--text); background: var(--surface-2); }
  .tl-add { margin-top: 4px; border-style: dashed; color: var(--text-sub); background: transparent; }
  .tl-add.cats { border-style: solid; }
  .tl-add[aria-current="true"] { border-color: var(--accent); color: var(--accent); background: var(--bg); }
  .cat-group { display: flex; flex-direction: column; gap: 2px; }
  .cat-group + .cat-group { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--line); }
  .cat-head { display: flex; align-items: center; gap: 6px; padding: 2px 4px 2px 6px; }
  .cat-name { font-size: 11px; font-weight: 700; letter-spacing: .04em; color: var(--text); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cat-name.loose { color: var(--text-faint); }
  .cat-n { font-size: 11px; color: var(--text-faint); }
  .cat-empty { font-size: 11.5px; color: var(--text-faint); padding: 4px 8px 6px; }
  .cat-list { display: flex; flex-direction: column; gap: 8px; }
  .cat-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .cat-row .text { flex: 1; min-width: 160px; }
  .cat-row .ord { display: flex; gap: 2px; }
  select.text { appearance: auto; }
  .swatches { display: flex; flex-wrap: wrap; gap: 8px; }
  .user-search { display: flex; flex-direction: column; gap: 4px; }
  .user-results { display: flex; flex-direction: column; border-radius: 6px; overflow: hidden; }
  .user-results:not(:empty) { border: 1px solid var(--line); max-height: 240px; overflow-y: auto; }
  .ur-item { display: flex; align-items: baseline; gap: 8px; width: 100%; text-align: left; border: none; border-radius: 0; border-bottom: 1px solid var(--line-soft); padding: 7px 10px; background: var(--bg); }
  .ur-item:last-child { border-bottom: none; }
  .ur-item:hover, .ur-item:focus-visible { background: var(--accent-soft); outline: none; }
  .ur-name { font-weight: 600; font-size: 12.5px; }
  .ur-id { font-size: 11px; color: var(--text-faint); font-family: var(--mono); }
  .ur-on { margin-left: auto; font-size: 11px; color: var(--ok); font-weight: 700; }
  .ur-msg { padding: 8px 10px; font-size: 12px; color: var(--text-sub); }
  .ur-msg.err { color: var(--danger); }
  .color-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .color-in { width: 40px; height: 30px; padding: 2px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); cursor: pointer; }
  .name-src { font-size: 11px; color: var(--text-faint); white-space: nowrap; }
  .color-preview { display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; max-width: 360px; }
  .cp-card { display: grid; grid-template-columns: 8px 1fr; column-gap: 9px; padding: 8px 11px; border-bottom: 1px solid var(--line-soft); font-size: 12.5px; }
  .cp-card:last-child { border-bottom: none; }
  .cp-card b { font-weight: 700; }
  .cp-card.read b { font-weight: 400; color: var(--text-sub); }
  .cp-meta { grid-column: 2; font-size: 11px; color: var(--text-sub); }
  .cp-meta em { font-style: normal; font-weight: 700; color: var(--updated); }
  .cp-dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 5px; grid-row: span 2; }
  .cp-card.unread { background: var(--unread-soft); } .cp-card.unread .cp-dot { background: var(--unread); }
  .cp-card.updated { background: var(--updated-soft); } .cp-card.updated .cp-dot { background: var(--updated); }
  .sw { width: 26px; height: 26px; padding: 0; border-radius: 50%; border: 2px solid var(--bg); background: var(--c); box-shadow: 0 0 0 1px var(--line); }
  .sw:hover { background: var(--c); box-shadow: 0 0 0 1px var(--text-faint); }
  .sw[aria-pressed="true"] { box-shadow: 0 0 0 2px var(--text); }
  .sw.none { background: linear-gradient(135deg, transparent 45%, var(--danger) 45%, var(--danger) 55%, transparent 55%), var(--bg); }
  .tl-item { border-left: 3px solid var(--bar, transparent) !important; }

  .editor { padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  .field { display: flex; flex-direction: column; gap: 6px; }
  .field > label, .field > .lab { font-size: 11px; font-weight: 700; letter-spacing: .04em; color: var(--text-sub); }
  .field .help { font-size: 11px; color: var(--text-faint); }
  .text { padding: 6px 9px; border: 1px solid var(--line); border-radius: 5px; background: var(--bg); font-size: 13px; width: 100%; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .opt {
    padding: 4px 10px; border-radius: 999px; border: 1px solid var(--line); background: var(--bg); font-size: 12px; color: var(--text-sub);
  }
  .opt:disabled { opacity: .7; cursor: default; }
  .opt[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); font-weight: 700; }
  .opt .sub { font-weight: 400; color: var(--text-faint); margin-left: 4px; font-size: 10.5px; }
  .add-row { display: flex; gap: 6px; }
  .add-row .text { flex: 1; min-width: 0; }
  .radio-row { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12.5px; }
  .radio-row label { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
  .preview { border: 1px solid var(--line); border-radius: 6px; background: var(--surface); padding: 10px 12px; font-size: 12px; }
  .preview .head { display: flex; justify-content: space-between; gap: 8px; color: var(--text-sub); margin-bottom: 6px; flex-wrap: wrap; }
  .preview .head b { color: var(--text); }
  .preview ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
  .preview li { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
  .preview li span { color: var(--text-faint); margin-right: 6px; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .actions .spacer { flex: 1; }
  .confirm { display: flex; gap: 8px; align-items: center; background: var(--danger-soft); color: var(--danger); padding: 6px 10px; border-radius: 6px; font-size: 12px; flex-wrap: wrap; }
  .dirty { font-size: 11px; color: var(--unread); font-weight: 700; }
  .saved { font-size: 11px; color: var(--ok); font-weight: 700; }
  /* ==================================================================
     Modern skin(v2.0)
     Layout: 濃淡2段の面(盤面とカラム)に、角丸の大きいカラムを浮かせる。
     文字: BIZ UDPゴシック(本文 Regular 400 / 見出し Bold 700。画面で読みやすい UD 書体。Windows 10 以降は端末にも入っている)、数字 JetBrains Mono
     ================================================================== */
  .root {
    --bg: #FFFFFF; --surface: #F3F5F9; --surface-2: #E9EDF4; --line: #DEE3EC; --line-soft: #EDF0F5;
    --text: #0F172A; --text-sub: #55607A; --text-faint: #8B94A9;
    --accent: #2F6BFF; --accent-ink: #FFFFFF; --accent-soft: #E7EEFF;
    --unread: #F07B1A; --unread-soft: #FFF4EA; --updated: #7B4DFF; --updated-soft: #F2EDFF;
    --ok: #12A16B; --danger: #E5484D; --danger-soft: #FDECEC;
    --font: "BIZ UDPGothic", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", Meiryo, system-ui, sans-serif;
    --display: "BIZ UDPGothic", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", Meiryo, system-ui, sans-serif;
    --w-body: 400; --w-head: 700;
    --mono: "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace;
    --shadow: 0 1px 2px rgba(15,23,42,.05), 0 6px 18px -8px rgba(15,23,42,.14);
    --shadow-lift: 0 2px 4px rgba(15,23,42,.06), 0 14px 28px -12px rgba(15,23,42,.24);
    --r-lg: 14px; --r-md: 10px; --r-sm: 7px;
    font-size: 13px; letter-spacing: .01em; font-weight: var(--w-body);
  }
  :where(.root) button, :where(.root) input, :where(.root) select { font-weight: inherit; }
  .root.dark {
    --bg: #161B26; --surface: #0E121A; --surface-2: #1F2533; --line: #2A3142; --line-soft: #222939;
    --text: #EEF1F7; --text-sub: #A3ADC2; --text-faint: #6F7A91;
    --accent: #6E9BFF; --accent-ink: #0B1020; --accent-soft: #1D2A4D;
    --unread: #FF9A45; --unread-soft: #2A2016; --updated: #A88BFF; --updated-soft: #241D3D;
    --ok: #3DD68C; --danger: #FF7276; --danger-soft: #3A1E22;
    --shadow: 0 1px 2px rgba(0,0,0,.35), 0 8px 20px -10px rgba(0,0,0,.6);
    --shadow-lift: 0 2px 6px rgba(0,0,0,.4), 0 16px 30px -12px rgba(0,0,0,.7);
  }
  .num, .col-count, .ur-id { font-family: var(--mono); }

  /* ---- 盤面 ---- */
  .board { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-lg); }
  .bar { background: transparent; border-bottom: 1px solid var(--line); padding: 14px 18px; gap: 14px; }
  .bar .ttl { font-family: var(--display); font-size: 19px; font-weight: var(--w-head); letter-spacing: 0; }
  .bar .total { font-size: 12.5px; }
  .bar .total b { font-family: var(--mono); font-size: 15px; }
  .row + .row { border-top: none; }
  .row { padding-top: 4px; }
  .row-head { padding: 14px 18px 2px; }
  .row-toggle { font-family: var(--display); font-size: 16px; font-weight: var(--w-head); letter-spacing: 0; }
  .row-toggle .caret { font-size: 9px; }
  .row-meta { font-size: 12px; }
  .row-meta b { font-family: var(--mono); }
  /* 横スクロールの領域を左右 20px 内側に収め、その外側を常に空けておく
     (列が横に流れても余白に列がかからず、余白の上ではページをスクロールできる) */
  .cols { gap: 14px; margin: 0 20px; padding: 12px 0 18px; scroll-padding-inline: 0; }
  .col { max-width: calc(100cqw - 80px); }

  /* ---- カラム ---- */
  .col {
    border: 1px solid var(--line); border-top: 1px solid var(--line); border-radius: var(--r-lg);
    background: var(--bg); box-shadow: var(--shadow); overflow: hidden; position: relative;
  }
  .col::before { content: ""; position: absolute; inset: 0 0 auto 0; height: 4px; background: var(--bar, var(--line)); }
  .col-head { padding: 16px 14px 10px; border-bottom: none; border-radius: 0; background: var(--bg); }
  .col.busy .col-head { background: var(--bg); }
  .col-name { font-family: var(--display); font-size: 15px; font-weight: var(--w-head); letter-spacing: 0; }
  .col-count {
    min-width: 26px; height: 22px; padding: 0 8px; border-radius: 999px; display: inline-grid; place-items: center;
    font-size: 12px; font-weight: 600; color: var(--unread); background: color-mix(in srgb, var(--unread) 14%, var(--bg));
  }
  .col-count.zero { color: var(--text-faint); background: var(--surface-2); font-weight: 400; }
  .col-count.upd { color: var(--updated); background: color-mix(in srgb, var(--updated) 14%, var(--bg)); }
  .col-tools { border-bottom: 1px solid var(--line-soft); padding: 4px 12px 10px; gap: 6px; }
  .seg { border: none; background: var(--surface-2); border-radius: 999px; padding: 2px; }
  .seg button { border-radius: 999px; padding: 3px 10px; font-size: 11.5px; }
  .seg button[aria-pressed="true"] { background: var(--bg); color: var(--text); box-shadow: 0 1px 2px rgba(15,23,42,.12); }
  .col-body { padding: 8px; display: flex; flex-direction: column; gap: 6px; overscroll-behavior-y: contain; overscroll-behavior-x: auto; }
  .col-body > .state-msg { padding: 28px 12px; }

  /* ---- カード ---- */
  .card {
    border-bottom: none; border-radius: var(--r-md); padding: 10px 8px 10px 12px; gap: 10px;
    background: var(--bg); border: 1px solid transparent;
    transition: background-color .15s ease, border-color .15s ease, box-shadow .15s ease;
  }
  /* 浮かせる動き(transform)は付けない: Chrome は transform 中の文字を別レイヤーに描き、文字がにじむ・ガタつくため */
  .card:hover { border-color: var(--line); box-shadow: var(--shadow); }
  .card.unread { background: var(--unread-soft); }
  .card.updated { background: var(--updated-soft); }
  .card.unread .dot { box-shadow: 0 0 0 3px color-mix(in srgb, var(--unread) 22%, transparent); }
  .card.updated .dot { box-shadow: 0 0 0 3px color-mix(in srgb, var(--updated) 22%, transparent); }
  .card a { font-size: 13.5px; line-height: 1.55; font-weight: 500; }
  .card.unread a, .card.updated a { font-weight: var(--w-head); }
  .card.read a { color: var(--text-sub); font-weight: var(--w-body); }
  .meta { gap: 3px 8px; margin-top: 5px; font-size: 11.5px; }
  .meta .num { font-size: 11px; color: var(--text-faint); }
  .chip.upd { font-family: var(--mono); font-size: 11px; font-weight: 600; }
  .excerpt { font-size: 12.5px; }
  .kind-ic { opacity: .8; }

  /* ---- 丸ボタン ---- */
  .mark { width: 22px; height: 22px; transition: background-color .15s, color .15s, border-color .15s, transform .12s; }
  .mark svg { width: 12px; height: 12px; }
  .mark:active { transform: scale(.9); }
  .card .mark:hover { background: var(--ok) !important; border-color: var(--ok) !important; color: #fff !important; }
  .card .mark.undo:hover { background: var(--unread) !important; border-color: var(--unread) !important; color: #fff !important; }
  .mark.all { background: var(--bg); }
  .mark.all:hover:not(:disabled) { background: var(--accent-soft); border-color: var(--accent) !important; color: var(--accent) !important; }

  /* ---- 汎用ボタン・入力 ---- */
  button { border-radius: var(--r-sm); }
  button.primary { border-radius: 999px; padding: 7px 16px; box-shadow: 0 4px 12px -4px color-mix(in srgb, var(--accent) 60%, transparent); }
  .text { border-radius: var(--r-sm); padding: 8px 11px; background: var(--bg); transition: border-color .15s, box-shadow .15s; }
  .text:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
  .opt { padding: 5px 12px; }
  .toast { border-radius: var(--r-md); padding: 9px 16px; font-size: 12.5px; }
  .skel-card { border-radius: var(--r-md); border-bottom: none; background: var(--bg); }

  /* ---- 設定マクロ ---- */
  .settings { border-radius: var(--r-lg); box-shadow: var(--shadow); }
  .settings .bar { background: var(--surface); }
  .tl-list { padding: 12px; gap: 6px; }
  .tl-item { border-radius: var(--r-md); padding: 10px 11px; }
  .tl-item .n { font-family: var(--display); font-size: 14px; font-weight: var(--w-head); }
  .tl-item[aria-current="true"] { box-shadow: var(--shadow-lift); }
  .cat-name { font-family: var(--display); font-size: 12px; font-weight: var(--w-head); letter-spacing: .02em; }
  .tl-add { border-radius: var(--r-md); padding: 8px; }
  .editor { padding: 20px 22px 22px; gap: 20px; }
  .field > label, .field > .lab { font-family: var(--display); font-size: 12.5px; font-weight: var(--w-head); letter-spacing: .02em; color: var(--text); }
  .preview { border-radius: var(--r-md); }

  @media (prefers-reduced-motion: no-preference) {
    /* 登場は透明度だけ(終わったあとに文字のレイヤーが残らないように fill は付けない) */
    .card.enter { animation: cfr-in .24s ease; }
    @keyframes cfr-in { from { opacity: 0; } to { opacity: 1; } }
  }
  @media (prefers-reduced-motion: reduce) {
    .card, .mark { transition: none; }
  }
  `;

  // ==========================================================================
  // mount helpers
  // ==========================================================================
  function readOpts(el) {
    const num = (v, d) => { const n = parseInt(v, 10); return isNaN(n) ? d : n; };
    return {
      // 設定と既読の保存単位。省略時はすべてのマクロで共通(ユーザーごとに分かれる)
      profile: el.getAttribute("data-profile") || el.getAttribute("data-settings-page") || "default",
      // 既読と設定を保存する設定ページのID(数字)。省略・数字以外ならこのブラウザに保存する
      settingsPage: /^\d+$/.test((el.getAttribute("data-settings-page") || "").trim()) ? el.getAttribute("data-settings-page").trim() : null,
      // PC の間で既読と設定を合わせる同期ページのID(数字)。省略時は設定ページを同期に使う(以前の版と同じ)
      syncPage: /^\d+$/.test((el.getAttribute("data-sync-page") || "").trim()) ? el.getAttribute("data-sync-page").trim() : null,
      days: num(el.getAttribute("data-days"), DEFAULTS.days),
      limit: Math.max(1, num(el.getAttribute("data-limit"), DEFAULTS.limit)),
      max: Math.max(1, num(el.getAttribute("data-max"), DEFAULTS.max)),
      concurrency: Math.max(1, num(el.getAttribute("data-concurrency"), DEFAULTS.concurrency)),
      height: num(el.getAttribute("data-height"), DEFAULTS.height),
      // data-height を書いたときだけ、その高さを既定にする(書かなければ画面の高さに合わせる)
      heightAttr: el.hasAttribute("data-height") ? num(el.getAttribute("data-height"), DEFAULTS.height) : null,
      pruneDays: DEFAULTS.pruneDays,
      theme: el.getAttribute("data-cfr-theme") || "light",
      fonts: el.getAttribute("data-fonts") || "google",
      // ページのタブのアイコンを Feed Reader のものにする("off" で付けない)
      favicon: (el.getAttribute("data-favicon") || "on") !== "off",
      stickyTop: el.hasAttribute("data-sticky-top") ? num(el.getAttribute("data-sticky-top"), 0) : null
    };
  }

  // Google Fonts は Shadow DOM の中では登録できないので、ページ側に1回だけ読み込む
  const FONT_URL = "https://fonts.googleapis.com/css2?family=BIZ+UDPGothic:wght@400;700&family=JetBrains+Mono:wght@400;600&display=swap";
  function ensureFonts(opts) {
    if (opts.fonts === "off" || document.getElementById("cfr-fonts")) return;
    const pre = document.createElement("link");
    pre.rel = "preconnect"; pre.href = "https://fonts.gstatic.com"; pre.crossOrigin = "anonymous";
    const link = document.createElement("link");
    link.id = "cfr-fonts"; link.rel = "stylesheet"; link.href = FONT_URL;
    document.head.appendChild(pre);
    document.head.appendChild(link);
  }

  function setupShadow(el, opts) {
    ensureFonts(opts);
    const shadow = el.shadowRoot || el.attachShadow({ mode: "open" });
    shadow.innerHTML = `<style>${CSS}</style><div class="root" style="container: cfr / inline-size"></div>`;
    const root = shadow.querySelector(".root");
    root.__cfrTheme = applyTheme(root, opts.theme);
    // Shadow DOM 内のキー操作は、外から見るとマクロの div が発生元に見える。
    // そのままだと Confluence のショートカット(e: 編集、c: 作成、/: 検索 など)が反応するので、
    // マクロの外へは伝えない。マクロ内の処理は伝わる前に終わっている。
    ["keydown", "keypress", "keyup"].forEach(type => {
      el.addEventListener(type, e => { e.stopPropagation(); });
    });
    return { shadow, root };
  }

  // テーマ: "light" | "dark" | "auto"(Confluence のカラーモード、なければ OS に合わせる)
  // 設定画面で選んだテーマがあればそれを、なければマクロの data-cfr-theme を使う
  function applyTheme(root, fallback) {
    const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    let mode = fallback;
    const update = () => {
      let dark = mode === "dark";
      if (mode === "auto") {
        // Confluence(Atlassian デザイントークン)は html[data-color-mode] にテーマを持つ
        const de = document.documentElement;
        const cm = de.getAttribute("data-color-mode");
        const t = cm === "dark" || cm === "light" ? cm : de.getAttribute("data-theme");
        dark = t === "dark" || (t !== "light" && !!(mq && mq.matches));
      }
      root.classList.toggle("dark", !!dark);
    };
    update();
    if (mq && mq.addEventListener) mq.addEventListener("change", update);
    new MutationObserver(update).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-color-mode"] });
    return { set(m) { const next = m || fallback; if (next !== mode) { mode = next; update(); } } };
  }

  function makeToast(root) {
    let timer = null;
    return function toast(msg, undo) {
      let el = root.querySelector(".toast");
      if (!el) { el = document.createElement("div"); el.className = "toast"; el.setAttribute("role", "status"); root.firstElementChild.appendChild(el); }
      el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">取り消す</button>' : ""}`;
      el.hidden = false;
      if (undo) el.querySelector("button").onclick = () => { undo(); el.hidden = true; };
      clearTimeout(timer);
      timer = setTimeout(() => { el.hidden = true; }, 5000);
    };
  }

  // ==========================================================================
  // VIEWER (ページの小窓 / PiP)
  // カードを押すと、ページを画面の上に浮かぶ小窓で開く。ドラッグで移動、右下で大きさを変えられる。
  // Chrome / Edge では、ほかのアプリより前に出る別ウィンドウ(Document Picture-in-Picture)にもできる。
  // 中身は Confluence のページそのもの(同じサイトなので iframe で読み込める)。
  // ==========================================================================
  const VIEWER_POS_KEY = "cfr-viewer:" + location.origin;
  // 小窓の中では Confluence のヘッダー・サイドバー・フッターを隠して本文だけにする(「ページ全体」で戻せる)
  const VIEWER_COMPACT_CSS = `
    #header, #header-precursor, #navigation, #footer, .ia-splitter-left, .ia-splitter-handle, .ia-fixed-sidebar, #app-switcher,
    #confluence-ui > header, header[role="banner"], .aui-header, #com-atlassian-confluence .aui-sidebar { display: none !important; }
    body { padding-top: 0 !important; }
    #main, .ia-content-container, .ia-splitter-right, #full-height-container, .ia-splitter { margin-left: 0 !important; padding-left: 0 !important; }
    #main { padding: 16px 20px 32px !important; }
    #content, .wiki-content { max-width: none !important; }`;
  const VIEWER_CSS = `
  .viewer { position: fixed; z-index: 4000; right: 20px; bottom: 20px; width: min(680px, calc(100vw - 40px)); height: min(72vh, 780px);
    min-width: 340px; min-height: 240px; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px);
    display: flex; flex-direction: column; background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: var(--r-lg, 12px);
    box-shadow: 0 2px 6px rgba(15,23,42,.10), 0 24px 60px -12px rgba(15,23,42,.35); overflow: hidden; resize: both; font-family: var(--font); font-size: 13px; }
  .root.dark .viewer { box-shadow: 0 2px 6px rgba(0,0,0,.4), 0 24px 60px -12px rgba(0,0,0,.7); }
  .viewer[hidden] { display: none; }
  .viewer:focus { outline: none; }
  .viewer.min { height: auto !important; min-height: 0; resize: none; }
  .viewer.min .v-body, .viewer.min .v-foot { display: none; }
  .v-head { display: flex; align-items: center; gap: 6px; padding: 7px 8px 7px 10px; border-bottom: 1px solid var(--line); background: var(--surface); cursor: grab; user-select: none; touch-action: none; }
  .v-head:active { cursor: grabbing; }
  .v-grip { width: 10px; height: 16px; flex-shrink: 0; color: var(--text-faint); }
  .v-title { flex: 1; min-width: 0; }
  .v-title b { display: block; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .v-title span { display: block; font-size: 11px; color: var(--text-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .v-btn { width: 26px; height: 26px; border-radius: 50%; border: 1px solid var(--line); background: var(--bg); color: var(--text-sub); display: inline-grid; place-items: center; padding: 0; cursor: pointer; flex-shrink: 0; text-decoration: none; }
  .v-btn:hover { color: var(--text); border-color: var(--text-faint); }
  .v-btn:disabled { opacity: .4; cursor: default; }
  .v-btn svg { width: 14px; height: 14px; }
  .v-btn:focus-visible, .v-txt:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .v-body { flex: 1; min-height: 0; position: relative; background: #fff; }
  .v-body iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; display: block; background: #fff; }
  .v-dragging .v-body iframe { pointer-events: none; }
  .v-msg { position: absolute; inset: 0; display: grid; place-items: center; padding: 24px; text-align: center; background: var(--bg); color: var(--text-sub); line-height: 1.8; }
  .v-msg[hidden] { display: none; }
  .v-msg b { display: block; color: var(--text); font-size: 14px; }
  .v-foot { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-top: 1px solid var(--line); background: var(--surface); font-size: 11.5px; color: var(--text-sub); flex-wrap: wrap; }
  .v-state { display: inline-flex; align-items: center; gap: 6px; }
  .v-state i { width: 8px; height: 8px; border-radius: 50%; background: var(--text-faint); }
  .v-state.unread i { background: var(--unread); } .v-state.updated i { background: var(--updated); }
  .v-txt { border: 1px solid var(--line); background: var(--bg); color: var(--text-sub); border-radius: 999px; padding: 2px 10px; font: inherit; font-size: 11.5px; cursor: pointer; }
  .v-txt:hover { color: var(--text); border-color: var(--text-faint); }
  .v-txt[aria-pressed="true"] { color: var(--accent); border-color: var(--accent); }
  .v-foot .spacer { flex: 1; }
  .v-pos { font-family: var(--mono); color: var(--text-faint); }
  .pip-doc .viewer { position: static; width: 100%; height: 100%; max-width: none; max-height: none; min-width: 0; border: 0; border-radius: 0; box-shadow: none; resize: none; }
  .pip-doc .v-head { cursor: default; }
  .pip-doc [data-v="pip"], .pip-doc [data-v="min"], .pip-doc .v-grip { display: none; }
  @media (max-width: 640px) {
    .viewer { left: 8px !important; right: 8px; top: auto !important; bottom: 8px; width: auto !important; height: 72vh; resize: none; min-width: 0; }
    .v-head { cursor: default; }
  }`;

  // hooks: { pageOf(id), isUnread(p), isUpdated(p), markRead(p), markUnread(p), nameOf(p), groupsOf(p), neighbors(id) → {prev, next, index, total}, onClose(), onNavigate(p) }
  function createViewer(opts, hooks) {
    const host = document.createElement("div");
    host.className = "cfr-viewer-host";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<style>${CSS}${VIEWER_CSS}</style><div class="root"><section class="viewer" hidden aria-label="ページ" tabindex="-1">
      <div class="v-head">
        <svg class="v-grip" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="3" r="1.3"/><circle cx="7" cy="3" r="1.3"/><circle cx="3" cy="8" r="1.3"/><circle cx="7" cy="8" r="1.3"/><circle cx="3" cy="13" r="1.3"/><circle cx="7" cy="13" r="1.3"/></svg>
        <button type="button" class="v-btn" data-v="back" title="前のページに戻る" aria-label="前のページに戻る" disabled><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8H3.5M7.5 4L3.5 8l4 4"/></svg></button>
        <div class="v-title"><b></b><span></span></div>
        <button type="button" class="v-btn" data-v="prev" title="前のカード(K)" aria-label="前のカード"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10l4-4 4 4"/></svg></button>
        <button type="button" class="v-btn" data-v="next" title="次のカード(J)" aria-label="次のカード"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg></button>
        <a class="v-btn" data-v="tab" href="#" target="_blank" rel="noopener" title="新しいタブで開く" aria-label="新しいタブで開く"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5M6.5 3.5h-3v9h9v-3"/></svg></a>
        <button type="button" class="v-btn" data-v="pip" title="別ウィンドウで最前面に出す(Chrome / Edge)" aria-label="別ウィンドウで最前面に出す"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="1.5"/><rect x="8" y="8" width="4.5" height="3.5" rx=".6" fill="currentColor"/></svg></button>
        <button type="button" class="v-btn" data-v="min" title="たたむ / 広げる" aria-label="たたむ / 広げる"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 8h8"/></svg></button>
        <button type="button" class="v-btn" data-v="close" title="閉じる(Esc)" aria-label="閉じる"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg></button>
      </div>
      <div class="v-body"><iframe title="ページの内容"></iframe><div class="v-msg" hidden></div></div>
      <div class="v-foot">
        <span class="v-state"><i></i><span></span></span>
        <button type="button" class="v-txt" data-v="toggle-read"></button>
        <button type="button" class="v-txt" data-v="full" aria-pressed="false" title="Confluence のヘッダーやサイドバーも表示する">ページ全体</button>
        <span class="spacer"></span>
        <span class="v-pos"></span>
      </div>
    </section></div>`;
    const vroot = shadow.querySelector(".root");
    vroot.__cfrTheme = applyTheme(vroot, opts.theme);
    const vEl = shadow.querySelector(".viewer");
    const head = shadow.querySelector(".v-head");
    const frame = shadow.querySelector("iframe");
    const msg = shadow.querySelector(".v-msg");
    const $ = s => shadow.querySelector(s);
    let current = null, full = false, pipWin = null, mounted = false;
    // 「前のページに戻る」: 小窓の中でリンクをたどったときは iframe の中で1つ戻る。
    // たどっていなければ、小窓で前に表示していたカードに戻る
    let cardHist = [];            // 前に表示していたカード { p, ctx }
    let innerUrls = [];           // 小窓の中でたどったページの URL(# だけの移動は数えない)
    let expectLoad = false;       // こちらから読み込んだ(たどった数に数えない)
    let backing = false;          // iframe の中で戻っている途中
    let ctxNow = null;

    ["keydown", "keypress", "keyup"].forEach(type => host.addEventListener(type, e => { if (type === "keydown") onKey(e); e.stopPropagation(); }));

    function mount() { if (!mounted) { document.body.appendChild(host); mounted = true; restorePos(); } }

    function restorePos() {
      let pos = null;
      try { pos = JSON.parse(localStorage.getItem(VIEWER_POS_KEY) || "null"); } catch (e) { /* 使えない環境 */ }
      if (!pos) return;
      const w = Math.min(pos.w || 0, innerWidth - 16), h = Math.min(pos.h || 0, innerHeight - 16);
      if (w >= 340) vEl.style.width = w + "px";
      if (h >= 240) vEl.style.height = h + "px";
      if (typeof pos.l === "number" && typeof pos.t === "number") {
        const l = Math.max(0, Math.min(innerWidth - 120, pos.l)), t = Math.max(0, Math.min(innerHeight - 44, pos.t));
        Object.assign(vEl.style, { left: l + "px", top: t + "px", right: "auto", bottom: "auto" });
      }
    }
    function savePos() {
      if (pipWin) return;
      const r = vEl.getBoundingClientRect();
      const pos = { w: Math.round(r.width), h: vEl.classList.contains("min") ? undefined : Math.round(r.height) };
      if (vEl.style.left) { pos.l = Math.round(r.left); pos.t = Math.round(r.top); }
      try {
        const prev = JSON.parse(localStorage.getItem(VIEWER_POS_KEY) || "null") || {};
        if (pos.h === undefined) pos.h = prev.h;
        localStorage.setItem(VIEWER_POS_KEY, JSON.stringify(pos));
      } catch (e) { /* 使えない環境 */ }
    }
    if (window.ResizeObserver) {
      let t = 0;
      new ResizeObserver(() => { if (vEl.hidden) return; clearTimeout(t); t = setTimeout(savePos, 300); }).observe(vEl);
    }

    // ドラッグで移動
    let drag = null;
    head.addEventListener("pointerdown", e => {
      if (e.button !== 0 || e.target.closest("button, a") || pipWin || matchMedia("(max-width: 640px)").matches) return;
      const r = vEl.getBoundingClientRect();
      drag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top };
      head.setPointerCapture(e.pointerId); vroot.classList.add("v-dragging");
    });
    head.addEventListener("pointermove", e => {
      if (!drag) return;
      const w = vEl.offsetWidth;
      const l = Math.round(Math.max(80 - w, Math.min(innerWidth - 80, drag.ox + e.clientX - drag.sx)));
      const t = Math.round(Math.max(0, Math.min(innerHeight - 44, drag.oy + e.clientY - drag.sy)));
      Object.assign(vEl.style, { left: l + "px", top: t + "px", right: "auto", bottom: "auto" });
    });
    const endDrag = () => { if (!drag) return; drag = null; vroot.classList.remove("v-dragging"); savePos(); };
    head.addEventListener("pointerup", endDrag);
    head.addEventListener("pointercancel", endDrag);
    head.addEventListener("dblclick", e => { if (!e.target.closest("button, a") && !pipWin) vEl.classList.toggle("min"); });

    // iframe の読み込み: 同じサイトのページなら本文だけの表示にする。表示できなければ案内を出す
    frame.addEventListener("load", () => {
      if (!current || frame.getAttribute("src") === "about:blank") return;
      let doc = null;
      try { doc = frame.contentDocument; } catch (e) { doc = null; }
      if (expectLoad) expectLoad = false;
      else if (backing) backing = false;
      else innerUrls.push(doc ? doc.URL : "");   // 小窓の中のリンクをたどった
      refresh(doc);
      if (!doc || !doc.body || doc.URL === "about:blank") {
        msg.innerHTML = `<div><b>このページは小窓に表示できませんでした</b>右上のボタンから新しいタブで開いてください。</div>`;
        msg.hidden = false;
        return;
      }
      msg.hidden = true;
      applyCompact(doc);
      // 小窓の中の Confluence のページでは、Confluence のショートカット(e: 編集、c: 作成 など)を止める。
      // Esc / J / K は小窓の操作に使う。入力欄の中と、Ctrl / ⌘ / Alt との組み合わせ(コピーなど)はそのまま
      try {
        const win = frame.contentWindow;
        if (win && !win.__cfrKeys) {
          win.__cfrKeys = true;
          const block = e => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const t = e.target;
            if (t && t.closest && t.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']")) return;
            if (e.type === "keydown") onKey(e);
            e.stopImmediatePropagation();
          };
          ["keydown", "keypress", "keyup"].forEach(type => win.addEventListener(type, block, true));
        }
      } catch (e) { /* 読めないページ */ }
    });
    function applyCompact(doc) {
      try {
        let st = doc.getElementById("cfr-viewer-compact");
        if (!full) {
          if (!st) { st = doc.createElement("style"); st.id = "cfr-viewer-compact"; (doc.head || doc.documentElement).appendChild(st); }
          st.textContent = VIEWER_COMPACT_CSS;
        } else if (st) st.remove();
      } catch (e) { /* 別サイトのページ */ }
    }

    function load(p) {
      msg.hidden = true;
      expectLoad = true; backing = false; innerUrls = [];
      const html = window.CFR && typeof window.CFR.viewerDoc === "function" ? window.CFR.viewerDoc(p) : null; // 負荷検証用(本物のページがない環境)
      if (html != null) { frame.removeAttribute("src"); frame.srcdoc = html; }
      else { frame.removeAttribute("srcdoc"); frame.src = p.url; }
    }

    // 小窓でいま表示しているページの URL(中のリンクをたどったあとは、たどった先)
    function shownUrl(p) {
      if (innerUrls.length) {
        try {
          const u = frame.contentDocument && frame.contentDocument.URL;   // ページ内の移動(#や履歴の書き換え)も拾う
          if (u && u !== "about:blank" && !u.startsWith("about:srcdoc")) return u;
        } catch (e) { /* 別サイトのページ */ }
        for (let i = innerUrls.length - 1; i >= 0; i--) if (innerUrls[i]) return innerUrls[i];
      }
      return (p && p.url) || "#";
    }
    function refresh(doc) {
      if (!current) return;
      const p = hooks.pageOf(current.id) || current;
      // 小窓の中でリンクをたどっているときは、そのページの名前を出す
      let inner = "";
      if (innerUrls.length) {
        try { inner = String((doc || frame.contentDocument).title || "").replace(/\s+-\s+[^-]*$/, "").trim(); } catch (e) { inner = ""; }
      }
      $(".v-title b").textContent = inner || hooks.titleOf(p);
      $('[data-v="back"]').disabled = !(innerUrls.length || cardHist.length);
      $(".v-title span").textContent = hooks.subOf(p);
      const unread = hooks.isUnread(p), upd = hooks.isUpdated(p);
      const st = $(".v-state");
      st.className = "v-state " + (upd ? "updated" : unread ? "unread" : "read");
      st.querySelector("span").textContent = unread ? (upd ? "更新された未読" : "未読") : "既読";
      $('[data-v="toggle-read"]').textContent = unread ? "既読にする" : "未読に戻す";
      $('[data-v="tab"]').href = shownUrl(p);
      $('[data-v="full"]').setAttribute("aria-pressed", String(full));
      const nb = hooks.neighbors(p.id);
      $('[data-v="prev"]').disabled = !nb.prev;
      $('[data-v="next"]').disabled = !nb.next;
      $(".v-pos").textContent = nb.total ? `${nb.index + 1} / ${nb.total}` : "";
      if (pipWin) pipWin.document.title = hooks.titleOf(p);
    }

    function open(p, ctx, isBack) {
      mount();
      const same = current && current.id === p.id;
      if (current && !same && !isBack) { cardHist.push({ p: current, ctx: ctxNow }); if (cardHist.length > 50) cardHist.shift(); }
      ctxNow = ctx === undefined ? ctxNow : ctx;
      current = p;
      vEl.hidden = false;
      vEl.classList.remove("min");
      if (!same) load(p);
      refresh();
      // キー操作を小窓で受ける(フォーカスがページ本体に落ちて Confluence のショートカットが動かないように)
      try { vEl.focus({ preventScroll: true }); } catch (e) { vEl.focus(); }
    }
    function close() {
      if (pipWin) { pipWin.close(); return; }   // pagehide で閉じる処理に進む
      if (!current) return;
      current = null;
      cardHist = []; innerUrls = []; expectLoad = false; backing = false;
      vEl.hidden = true;
      frame.removeAttribute("srcdoc"); frame.src = "about:blank";
      hooks.onClose();
    }
    function back() {
      if (!current) return;
      if (innerUrls.length) {
        innerUrls.pop();
        const to = innerUrls[innerUrls.length - 1];
        // 1つ前にたどったページへ。たどる前(カードのページ)に戻るときは読み込み直す
        if (to) { try { backing = true; frame.contentWindow.location.replace(to); return; } catch (e) { backing = false; innerUrls = []; } }
        load(current); refresh(); return;
      }
      const prev = cardHist.pop();
      if (prev) hooks.onNavigate(prev.p, prev.ctx, true);
    }
    function step(d) {
      if (!current) return;
      const nb = hooks.neighbors(current.id);
      const p = d > 0 ? nb.next : nb.prev;
      if (p) hooks.onNavigate(p);
    }

    function onKey(e) {
      if (!current || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const t = e.composedPath ? e.composedPath()[0] : e.target;
      if (t && t.closest && t.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']")) return;
      const k = (e.key || "").toLowerCase();
      if (k === "escape") { e.preventDefault(); close(); }
      else if (k === "b") { e.preventDefault(); back(); }
      else if (k === "j" || k === "k") { e.preventDefault(); step(k === "j" ? 1 : -1); }
    }

    shadow.addEventListener("click", e => {
      const b = e.target.closest("[data-v]");
      if (!b || !current) return;
      const p = hooks.pageOf(current.id) || current;
      switch (b.dataset.v) {
        case "back": back(); break;
        case "prev": step(-1); break;
        case "next": step(1); break;
        case "close": close(); break;
        case "min": vEl.classList.toggle("min"); break;
        case "tab": b.href = shownUrl(p); break; // 押した時点で表示中のページを新しいタブで開く
        case "pip": toPip(); break;
        case "full": full = !full; try { applyCompact(frame.contentDocument); } catch (err) { /* 読めない */ } refresh(); break;
        case "toggle-read": if (hooks.isUnread(p)) hooks.markRead(p); else hooks.markUnread(p); break;
      }
    });

    async function toPip() {
      if (!("documentPictureInPicture" in window)) { hooks.toast("このブラウザでは別ウィンドウにできません(Chrome / Edge で使えます)"); return; }
      try {
        const w = await window.documentPictureInPicture.requestWindow({ width: Math.max(380, vEl.offsetWidth), height: Math.max(320, vEl.offsetHeight) });
        pipWin = w;
        w.document.body.style.margin = "0";
        w.document.body.style.height = "100vh";
        vroot.classList.add("pip-doc");
        host.style.cssText = "display:block;height:100%";
        expectLoad = true; innerUrls = [];   // 移すと iframe は元のページを読み込み直す
        w.document.body.append(host);   // iframe は移すと読み込み直しになる(load で本文だけの表示をかけ直す)
        w.addEventListener("keydown", onKey);
        refresh();
        w.addEventListener("pagehide", () => {
          pipWin = null;
          vroot.classList.remove("pip-doc");
          host.style.cssText = "";
          document.body.appendChild(host);
          close();
        });
      } catch (err) {
        hooks.toast("別ウィンドウにできませんでした。この画面の中では小窓で表示します");
      }
    }

    // ボードのテーマに合わせる
    return {
      open, close, refresh, onKey,
      get currentId() { return current ? current.id : null; },
      setTheme(m) { vroot.__cfrTheme.set(m); }
    };
  }

  // ==========================================================================
  // BOARD (タイムライン)
  // ==========================================================================
  // マクロを含むページのスクロール領域(Confluence はレイアウトによって window 以外のこともある)
  function scrollParent(node) {
    let n = node.parentElement;
    while (n && n !== document.body && n !== document.documentElement) {
      const st = getComputedStyle(n);
      if (/(auto|scroll)/.test(st.overflowY) && n.scrollHeight > n.clientHeight) return n;
      n = n.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function mountBoard(el) {
    const opts = readOpts(el);
    const store = getStore(opts);
    const host = el;
    const { shadow, root } = setupShadow(el, opts);
    root.innerHTML = `<div class="board"></div>`;
    const boardEl = root.firstElementChild;
    // 上部のバーは描き直さない(検索欄の入力中にフォーカスや変換が切れないように)
    boardEl.innerHTML = `
      <div class="bar" hidden>
        <span class="total" data-sum="bar"></span>
        <label class="search">
          ${SEARCH_SVG}
          <input type="search" class="search-in" placeholder="ページ名・更新者で絞り込み" aria-label="ページ名・更新者で絞り込み(全グループ)" autocomplete="off" spellcheck="false">
          <button type="button" class="search-clear" data-act="search-clear" title="検索をクリア" aria-label="検索をクリア" hidden>×</button>
        </label>
        <button type="button" class="hide-empty" data-act="hide-empty" aria-pressed="false" title="既読のグループ(未読が0件の列)を隠す">
          <svg class="eye-on" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>
          <svg class="eye-off" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 2.5l11 11M6.6 3.7A6.6 6.6 0 0 1 8 3.5c4.1 0 6.5 4.5 6.5 4.5a11 11 0 0 1-1.9 2.4M4.2 4.9A11 11 0 0 0 1.5 8s2.4 4.5 6.5 4.5c1 0 1.9-.3 2.7-.7M6.6 6.6a2 2 0 0 0 2.8 2.8"/></svg>
          <span>既読のグループを隠す</span>
        </button>
        <button type="button" class="hide-empty digest-btn" data-act="digest" aria-pressed="false" title="未読のページの変更点を一覧で見る">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3.5h10M3 8h6M3 12.5h8"/><path d="M12 7l2 2-2 2"/></svg>
          <span>変更点</span>
        </button>
        <span class="hits" data-sum="hits" aria-live="polite"></span>
        <span class="spacer"></span>
        <span class="save-err" data-sum="err"></span>
        <span class="stamp" data-sum="stamp"></span>
        <button type="button" class="mark all" data-act="refresh-all" title="すべて更新(新しい更新を取得)" aria-label="すべて更新">${REFRESH_SVG}</button>
        <nav class="home-links" data-sum="links" aria-label="リンク" hidden></nav>
        <div class="cat-tabs" data-sum="tabs" hidden></div>
      </div>
      <div class="bar-spacer" hidden></div>
      <div class="rows" tabindex="-1"></div>
      <div class="digest" tabindex="-1" hidden aria-label="変更点"></div>`;
    const barEl = boardEl.querySelector(".bar");
    const barSpacer = boardEl.querySelector(".bar-spacer");
    const rowsEl = boardEl.querySelector(".rows");
    const digestEl = boardEl.querySelector(".digest");
    const searchIn = barEl.querySelector(".search-in");
    const searchClear = barEl.querySelector(".search-clear");
    const toast = makeToast(root);
    const colScroll = {};

    const rowScroll = {};
    // 列の高さ: 設定 → data-height → 画面に合わせる(上部のバー・タブの下から画面の下端まで)
    const fitHeight = () => {
      const top = (opts.stickyTop != null ? opts.stickyTop : measureStickyTop()) + (barEl.offsetHeight || 96);
      return Math.max(MIN_H, Math.round(window.innerHeight - top - 36));
    };
    const colHeight = () => store.state.display.height || opts.heightAttr || fitHeight();
    // ---- 大カテゴリのタブ ----
    // 選んだタブは覚えない(ページを開くたびに、押せる最初のタブから)。以前の版が残した記録は消す
    let activeRow = null, tabsChosen = false;
    try { localStorage.removeItem(`cfr-tab:${location.origin}|${opts.profile}`); } catch (e) { /* 使えない環境 */ }
    store.focusRow = activeRow;
    const rowIdOf = r => r.cat ? r.cat.id : "__loose__";
    const tabMode = () => rowsOf(store.state).length > 1;
    // 既読のグループを隠すとき、未読の列が1つもないカテゴリのタブは押せない
    const rowEnabled = r => !hideEmpty() || r.tls.some(t => !colHidden(t));
    // この列が今の表示に出ているべきか(タブ・たたみ・既読のグループを隠す)
    function wantShown(t) {
      if (hideEmpty() && colHidden(t)) return false;
      if (tabMode()) return (t.categoryId && store.state.categories.some(c => c.id === t.categoryId) ? t.categoryId : "__loose__") === activeRow;
      const c = store.state.categories.find(x => x.id === t.categoryId);
      return c ? !c.collapsed : !looseCollapsed;
    }
    function currentRow(rows) {
      let r = rows.find(x => rowIdOf(x) === activeRow);
      // 最初に開いたとき(と、選んでいたカテゴリがなくなったとき)は、押せる最初のタブ
      if (!r || (!tabsChosen && !rowEnabled(r))) r = rows.find(rowEnabled) || null;
      if (r) activeRow = rowIdOf(r);
      tabsChosen = true;
      store.focusRow = activeRow;
      return r;
    }
    function selectRow(id) {
      activeRow = id; tabsChosen = true;
      digestKeep.clear();
      store.focusRow = id;
      render();
    }
    // 検索バーの下のリンク。内容が変わったときだけ描き直す(フォーカスを失わないように)
    let linksSig = null;
    function renderLinks() {
      const el = barEl.querySelector('[data-sum="links"]');
      if (!el) return;
      const list = store.ready ? (store.state.links || []) : [];
      const sig = JSON.stringify(list);
      if (sig === linksSig) return;
      linksSig = sig;
      el.innerHTML = list.map(l => `<a class="home-link" href="${esc(l.url)}" target="_blank" rel="noopener" title="${esc(l.text ? l.text + "\n" + l.url : l.url)}">${LINK_SVG}<span>${esc(l.text || l.url)}</span></a>`).join("");
      el.hidden = !list.length;
    }
    function renderTabs() {
      const el = barEl.querySelector('[data-sum="tabs"]');
      if (!el) return;
      if (!tabMode() || !store.ready) { el.hidden = true; el.innerHTML = ""; return; }
      const rows = rowsOf(store.state);
      const focused = shadow.activeElement && shadow.activeElement.closest && shadow.activeElement.closest(".cat-tab");
      const focusId = focused ? focused.dataset.row : null;
      const searching = terms.length > 0;
      const tabs = rows.map(r => {
        const id = rowIdOf(r), on = id === activeRow, en = rowEnabled(r);
        const pages = pagesOfRow(r.tls);
        const unread = pages.filter(store.isUnread);
        const nNew = unread.filter(p => !store.isUpdated(p)).length, nUpd = unread.length - nNew;
        const hits = searching ? pages.filter(p => matches(p) && r.tls.some(t => (store.cache[t.id] || []).includes(p) && inView(t, p))).length : 0;
        const busy = !r.tls.some(t => store.cache[t.id]) && r.tls.some(t => store.isBusy(t.id));
        const cnt = searching ? `<span class="tab-hits">${hits}</span>`
          : busy ? `<span class="tab-busy" aria-hidden="true"></span>`
          : `${nNew ? `<span class="col-count">${nNew}</span>` : ""}${nUpd ? `<span class="col-count upd">${nUpd}</span>` : ""}`;
        return `<button type="button" class="cat-tab ${unread.length ? "" : "none"}" role="tab" data-act="tab" data-row="${esc(id)}" aria-selected="${on}" tabindex="${on ? 0 : -1}" ${en ? "" : `disabled aria-disabled="true" title="未読のグループがありません"`}><span class="tab-name">${esc(r.cat ? r.cat.name : "未分類")}</span>${cnt}</button>`;
      }).join("");
      const cur = rows.find(r => rowIdOf(r) === activeRow);
      const canRead = cur && pagesOfRow(cur.tls).some(p => store.isUnread(p) && matches(p));
      el.innerHTML = `<div class="tab-list" role="tablist" aria-label="大カテゴリ">${tabs}</div>${cur ? `<button type="button" class="mark all" data-act="read-row" data-row="${esc(activeRow)}" ${canRead ? "" : "disabled"} title="${searching ? "このカテゴリの一致したページをすべて既読にする" : "このカテゴリをすべて既読にする"}" aria-label="${esc(cur.cat ? cur.cat.name : "未分類")}をすべて既読にする">${CHECK_SVG}</button>` : ""}`;
      el.hidden = false;
      if (focusId) { const b = el.querySelector(`.cat-tab[data-row="${cssId(focusId)}"]`); if (b && !b.disabled) b.focus({ preventScroll: true }); }
    }
    // タブは ← → でも切り替えられる
    barEl.addEventListener("keydown", e => {
      const t = e.target.closest && e.target.closest(".cat-tab");
      if (!t || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      e.preventDefault();
      const all = Array.from(barEl.querySelectorAll(".cat-tab:not(:disabled)"));
      const i = all.indexOf(t), next = all[(i + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length];
      if (next) { selectRow(next.dataset.row); const b = barEl.querySelector(`.cat-tab[data-row="${cssId(next.dataset.row)}"]`); if (b) b.focus(); }
    });
    window.addEventListener("resize", () => {
      if (store.state.display.height || opts.heightAttr) return;
      const h = colHeight() + "px";
      boardEl.querySelectorAll(".cols").forEach(c => { c.style.height = h; });
    });
    const seenCards = new Set(); // 一度表示したカード(ページID:版)
    const colWidth = () => store.state.display.width || DEFAULT_W;
    let looseCollapsed = false;
    // 列ごとに描くカードの数。多い列でも最初は CHUNK 件だけ描き、列を下へスクロールしたら追加で描く
    // (グループが多いとき、全カードを一度に描くと画面が重くなるため)
    const CHUNK = 40;
    const colShown = {};
    const shownOf = id => colShown[id] || CHUNK;

    // ---- ページの小窓 ----
    let viewingId = null, viewingTl = null, viewerObj = null;
    const useViewer = () => store.state.display.openIn !== "tab" && !store.source.demo;
    function viewer() {
      if (viewerObj) return viewerObj;
      viewerObj = createViewer(opts, {
        pageOf: id => store.allPages().find(x => x.id === id),
        titleOf: p => store.titleOf(p),
        subOf: p => {
          const t = store.state.timelines.find(x => x.id === viewingTl);
          return [store.displayName(p.editor), relTime(p.updatedAt), t ? t.name : ""].filter(Boolean).join(" ・ ");
        },
        isUnread: p => store.isUnread(p),
        isUpdated: p => store.isUpdated(p),
        markRead: p => store.markRead([p]),
        markUnread: p => store.markUnread([p]),
        neighbors: id => {
          // 変更点の一覧から開いたときは、一覧の並び順で前後に移る
          const t = store.state.timelines.find(x => x.id === viewingTl);
          if (!digestOpen && !t) return { prev: null, next: null, index: -1, total: 0 };
          const list = digestOpen ? digestPages().map(x => x.p) : colList(t).list;
          const i = list.findIndex(x => x.id === id);
          return { prev: i > 0 ? list[i - 1] : null, next: i < 0 ? (list[0] || null) : (list[i + 1] || null), index: i, total: list.length };
        },
        onNavigate: (p, ctx, isBack) => openInViewer(p, ctx || viewingTl, isBack),
        onClose: () => {
          const prev = viewingId; viewingId = null;
          if (prev) schedule("read", [prev]);
          // フォーカスをタイムラインに戻す(キー操作が Confluence のショートカットに渡らないように)
          try { (digestOpen ? digestEl : rowsEl).focus({ preventScroll: true }); } catch (e) { /* 無視 */ }
        },
        toast: m => toast(m)
      });
      viewerObj.setTheme(store.state.display.theme);
      return viewerObj;
    }
    // 小窓で開いたページは既読にする。前に表示していたページは、未読の表示からここで消える
    // ---- 変更点の一覧 ----
    // 開いているタブ(タブがなければ全部)の未読ページを、重要な更新者のものから順に並べ、本文の変更点を見せる
    let digestOpen = false;
    const digestCache = new Map();     // "ページID:比べる版:今の版" -> { state, res, notes, error }
    const digestBase = new Map();      // ページID -> { from, to, label }(開いている間は固定。既読にしても比べる相手を変えない)
    const digestKeep = new Set();      // 開いている間に既読にしたページも残す
    const digestExpanded = new Set();
    const DG_FIRST = 3;                // はじめに見せる変更の数
    let digestIO = null;
    function setDigest(on) {
      digestOpen = on; digestDirty = false;
      if (!on) { digestKeep.clear(); digestBase.clear(); digestExpanded.clear(); }
      render();
      (on ? digestEl : rowsEl).focus({ preventScroll: true });
    }
    function digestPages() {
      const row = tabMode() ? currentRow(rowsOf(store.state)) : null;
      const tls = row ? row.tls : store.state.timelines;
      const map = new Map();
      tls.forEach(t => (store.cache[t.id] || []).forEach(p => {
        if (map.has(p.id) || !matches(p)) return;
        if (!store.isUnread(p) && !digestKeep.has(p.id)) return;
        digestKeep.add(p.id);
        map.set(p.id, { p, tl: t.id });
      }));
      return Array.from(map.values()).sort((a, b) => (store.isImportant(b.p) - store.isImportant(a.p)) || (timeOf(b.p) - timeOf(a.p)));
    }
    function baseOf(p) {
      const b = digestBase.get(p.id);
      if (b && b.to === p.version) return b;
      const r = store.state.read[p.id];
      const nb = r && r.v > 0 && r.v < p.version ? { from: r.v, to: p.version, label: `前に読んだ v${r.v} から` }
        : p.version > 1 ? { from: p.version - 1, to: p.version, label: "前の版から(まだ読んでいないページ)" }
        : { from: null, to: p.version, label: "新しいページ" };
      digestBase.set(p.id, nb);
      return nb;
    }
    const dgKey = (p, b) => `${p.id}:${b.from}:${b.to}`;
    // 更新のカード(前に読んだあとで版が上がったページ)と比べる版。変更点の一覧の「前に読んだ版から」と同じ答えを使い回す
    const cardBase = p => { const r = store.state.read[p.id]; return r && r.v > 0 && r.v < p.version ? { from: r.v, to: p.version } : null; };
    async function loadDiff(p, base) {
      const b = base || baseOf(p), key = dgKey(p, b);
      if (digestCache.has(key) || !store.source.getBody) return;
      digestCache.set(key, { state: "loading" });
      try {
        const [cur, old] = await Promise.all([store.source.getBody(p.id), b.from ? store.source.getBody(p.id, b.from) : Promise.resolve(null)]);
        const res = DIFF.compare(old ? old.html : null, cur.html);
        let notes = b.from && store.source.versionNotes ? await store.source.versionNotes(p.id, b.from, b.to) : [];
        if (!notes.length && cur.message) notes = [{ number: b.to, message: cur.message, by: "" }];
        digestCache.set(key, { state: "done", res, notes });
      } catch (e) {
        digestCache.set(key, { state: "error", error: e.message || String(e) });
      }
      if (digestOpen) patchDigestItem(p.id);
      patchCardDiffs(p.id);
    }
    // ---- 更新のカードの変更点 ----
    const cardDiffOn = () => store.state.display.cardDiff !== false && !!store.source.getBody;
    const cardExpanded = new Set();
    const CD_TAG = { row: "表", h: "見出し", img: "画像", code: "コード" };
    function cdLine(c) {
      const tag = CD_TAG[c.k] ? `<span class="dg-tag">${CD_TAG[c.k]}</span>` : "";
      if (c.k === "img") return `<span class="cd-line ${c.type === "del" ? "del" : "add"}">${tag}${c.type === "del" ? "削除" : "追加"}: ${esc(c.type === "del" ? c.old : c.now)}</span>`;
      if (c.type === "del") return `<span class="cd-line del">${tag}<s>${esc(c.old)}</s></span>`;
      if (c.type === "add") return `<span class="cd-line add">${tag}${esc(c.now)}</span>`;
      if (c.split) return `<span class="cd-line del">${tag}<s>${esc(c.old)}</s></span><span class="cd-line add">${tag}${esc(c.now)}</span>`;
      return `<span class="cd-line mod">${tag}${c.segs.map(sg => sg.t === "=" ? esc(sg.s) : sg.t === "-" ? `<del>${esc(sg.s)}</del>` : `<ins>${esc(sg.s)}</ins>`).join("")}</span>`;
    }
    // カードの中の変更点(最初の1件。「ほか n 件」で全部)
    function cardDiffInner(p) {
      const b = cardBase(p);
      const e = b && digestCache.get(dgKey(p, b));
      if (!e || e.state === "loading") return `<span class="cd-msg">変更点を読み込んでいます…</span>`;
      if (e.state === "error") return `<span class="cd-msg">変更点を読めませんでした</span>`;
      const r = e.res;
      if (!r.count) return `<span class="cd-msg">文章の変更はありません(書式などの変更)</span>`;
      const all = r.groups.flatMap(g => g.items);
      const open = cardExpanded.has(p.id);
      const shown = open ? all : all.slice(0, 1);
      let html = "", lastPath = null;
      shown.forEach(c => {
        const path = c.path.length ? c.path[c.path.length - 1] : "";   // 列は狭いので見出しは最後の1段だけ
        if (path && path !== lastPath) html += `<span class="cd-path">${esc(path)}</span>`;
        lastPath = path;
        html += cdLine(c);
      });
      if (all.length > 1) html += `<button type="button" class="cd-more" data-act="cd-more" data-page="${esc(p.id)}">${open ? "たたむ" : `ほか ${all.length - 1} 件`}</button>`;
      return html;
    }
    function cardDiffHtml(p) {
      if (!cardDiffOn() || p.kind === "comment" || !store.isUpdated(p) || !cardBase(p)) return "";
      const e = digestCache.get(dgKey(p, cardBase(p)));
      return `<div class="cd ${cardExpanded.has(p.id) ? "open" : ""}" ${e ? "" : `data-dneed="1"`}>${cardDiffInner(p)}</div>`;
    }
    // 読み終えたページのカード(同じページが複数の列にあればすべて)の変更点だけを差し替える
    function patchCardDiffs(id) {
      boardEl.querySelectorAll(`.card[data-id="${cssId(id)}"] .cd`).forEach(el => {
        const p = store.allPages().find(x => x.id === id);
        if (!p) return;
        el.removeAttribute("data-dneed");
        el.classList.toggle("open", cardExpanded.has(id));
        el.innerHTML = cardDiffInner(p);
      });
    }
    // 画面に見えてきた更新のカードから本文を読む(列の外・隠れたカードは読まない)
    let cardIO = null;
    function observeCardDiffs() {
      if (!cardDiffOn()) return;
      const need = rowsEl.querySelectorAll(".cd[data-dneed]");
      if (!need.length) return;
      if (!("IntersectionObserver" in window)) return;
      if (!cardIO) cardIO = new IntersectionObserver(ents => ents.forEach(en => {
        if (!en.isIntersecting) return;
        cardIO.unobserve(en.target);
        const card = en.target.closest(".card");
        const p = card && store.allPages().find(x => x.id === card.dataset.id);
        const b = p && cardBase(p);
        if (b) loadDiff(p, b);
      }), { rootMargin: "120px 0px" });
      need.forEach(n => cardIO.observe(n));
    }
    // 読み終えた項目だけを差し替える(一覧全体は描き直さない)
    function patchDigestItem(id) {
      const el = digestEl.querySelector(`.dg-item[data-id="${cssId(id)}"]`);
      if (!el) return;
      const x = digestPages().find(y => y.p.id === id);
      if (!x) return;
      const tmp = document.createElement("div");
      tmp.innerHTML = dgItemHtml(x);
      const fresh = tmp.firstElementChild;
      const hadFocus = el.contains(shadow.activeElement);
      el.replaceWith(fresh);
      if (hadFocus) digestEl.focus({ preventScroll: true });
    }
    const hm = iso => { const d = new Date(iso), n = new Date(); const t = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; return d.toDateString() === n.toDateString() ? t : `${d.getMonth() + 1}/${d.getDate()} ${t}`; };
    const DG_TAG = { row: "表", h: "見出し", img: "画像", code: "コード" };
    function dgLine(c, added) {
      const tag = DG_TAG[c.k] ? `<span class="dg-tag">${DG_TAG[c.k]}</span>` : "";
      if (c.k === "img") return `<div class="dg-line ${added ? "new" : c.type === "del" ? "del" : "add"}">${tag}${c.type === "del" ? "画像を削除" : "画像を追加"}: ${esc(c.type === "del" ? c.old : c.now)}</div>`;
      if (c.type === "del") return `<div class="dg-line del">${tag}<s>${esc(c.old)}</s></div>`;
      if (c.type === "add") return `<div class="dg-line ${added ? "new" : "add"}">${tag}${esc(c.now)}</div>`;
      if (c.split) return `<div class="dg-line del">${tag}<s>${esc(c.old)}</s></div><div class="dg-line add">${tag}${esc(c.now)}</div>`;
      return `<div class="dg-line mod">${tag}${c.segs.map(sg => sg.t === "=" ? esc(sg.s) : sg.t === "-" ? `<del>${esc(sg.s)}</del>` : `<ins>${esc(sg.s)}</ins>`).join("")}</div>`;
    }
    function dgBody(p, e) {
      if (p.kind === "comment") return `<div class="dg-line new"><span class="dg-tag">コメント</span>${esc(p.excerpt || "")}</div>`;
      if (!store.source.getBody) return `<div class="dg-msg">この環境では変更点を読めません</div>`;
      if (!e || e.state === "loading") return `<div class="dg-msg"><span class="spin" aria-hidden="true"></span>変更点を読み込んでいます…</div>`;
      if (e.state === "error") return `<div class="dg-msg err">変更点を読めませんでした: ${esc(e.error)} <button type="button" class="link-btn" data-act="dg-retry" data-key="${esc(dgKey(p, baseOf(p)))}">もう一度</button></div>`;
      const r = e.res;
      if (r.added) {
        // 新しいページは全文が「追加」になるので、見出しの目次と書き出しだけを見せる
        const all = r.groups.flatMap(g => g.items);
        const hs = all.filter(c => c.k === "h").map(c => c.now), first = all.filter(c => c.k === "text").slice(0, 2);
        return `<div class="dg-msg">新しいページです</div>${hs.length ? `<div class="dg-outline"><span class="dg-tag">見出し</span>${hs.slice(0, 10).map(esc).join(" ／ ")}${hs.length > 10 ? ` ほか ${hs.length - 10}` : ""}</div>` : ""}${first.map(c => dgLine(c, true)).join("")}`;
      }
      if (!r.count) return `<div class="dg-msg">本文の文章に変更はありません(書式・マクロの設定などの変更です)</div>`;
      const open = digestExpanded.has(p.id);
      let left = open ? Infinity : DG_FIRST, html = "", shown = 0;
      for (const g of r.groups) {
        if (left <= 0) break;
        const items = g.items.slice(0, left);
        left -= items.length; shown += items.length;
        html += `${g.path.length ? `<div class="dg-path">${g.path.map(esc).join(" <span aria-hidden=\"true\">&gt;</span> ")}</div>` : ""}${items.map(c => dgLine(c, r.added)).join("")}`;
      }
      const rest = r.count - shown;
      if (rest > 0) html += `<button type="button" class="dg-more" data-act="dg-more" data-page="${esc(p.id)}">ほか ${rest} 件の変更を表示</button>`;
      else if (open && r.count > DG_FIRST) html += `<button type="button" class="dg-more" data-act="dg-more" data-page="${esc(p.id)}">たたむ</button>`;
      return html;
    }
    function dgItemHtml({ p, tl }) {
        const b = baseOf(p), e = digestCache.get(dgKey(p, b));
        const unread = store.isUnread(p), imp = store.isImportant(p), title = store.titleOf(p);
        const notes = e && e.notes && e.notes.length ? e.notes.slice(0, 3).map(n => `<div class="dg-note"><span class="dg-tag">変更メモ v${n.number}</span>${esc(n.message)}${n.by ? `<span class="dg-note-by">${esc(n.by)}</span>` : ""}</div>`).join("") : "";
        return `
        <article class="dg-item ${unread ? "" : "read"} ${p.id === viewingId ? "viewing" : ""}" data-id="${esc(p.id)}" data-tl="${esc(tl)}" ${!e && p.kind !== "comment" ? "data-need=\"1\"" : ""}>
          <div class="dg-head">
            ${imp ? `<span class="prio" title="重要な更新者が更新しました">優先度：高</span>` : ""}
            <span class="dg-time">${esc(hm(p.updatedAt))} 更新</span>
            ${unread
              ? `<button type="button" class="mark" data-act="mark-read" data-page="${esc(p.id)}" title="開かずに既読にする" aria-label="「${esc(title)}」を開かずに既読にする">${CHECK_SVG}</button>`
              : `<button type="button" class="mark undo" data-act="mark-unread" data-page="${esc(p.id)}" title="未読に戻す" aria-label="「${esc(title)}」を未読に戻す"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="8" cy="8" r="4.5"/></svg></button>`}
          </div>
          <a class="dg-title" href="${esc(p.url)}" target="_blank" rel="noopener" data-page="${esc(p.id)}">${highlight(title)}</a>
          <div class="dg-sub">${esc(p.spaceKey || "")} ・ ${highlight(store.displayName(p.editor))}${p.by && p.by.username !== p.editor.username ? ` ・ ${esc(p.by.displayName || p.by.username)}も更新` : ""} ・ ${p.kind === "comment" ? "コメント" : `${esc(b.label)} ・ v${p.version}`}</div>
          ${notes}
          <div class="dg-body">${dgBody(p, e)}</div>
        </article>`;
    }
    function renderDigest() {
      const list = digestPages();
      const row = tabMode() ? currentRow(rowsOf(store.state)) : null;
      const scope = row ? (row.cat ? row.cat.name : "未分類") : "すべてのグループ";
      const head = `<div class="dg-top"><b>変更点</b><span>${esc(scope)}の未読 ${list.filter(x => store.isUnread(x.p)).length} 件</span><span class="spacer"></span><button type="button" class="ghost-btn" data-act="digest">グループの表示に戻る</button></div>`;
      if (!list.length) { digestEl.innerHTML = head + `<div class="all-hidden"><b>未読のページはありません</b></div>`; return; }
      const items = list.slice(0, 150).map(dgItemHtml).join("");
      digestEl.innerHTML = head + `<div class="dg-list">${items}</div>` + (list.length > 150 ? `<div class="dg-msg">ほか ${list.length - 150} 件は、既読にすると順に出ます</div>` : "");
      // 見えてきた項目から本文を読む(全部を一度に読まない)
      if (digestIO) digestIO.disconnect();
      const need = digestEl.querySelectorAll(".dg-item[data-need]");
      const byId = new Map(list.map(x => [x.p.id, x.p]));
      if ("IntersectionObserver" in window) {
        digestIO = new IntersectionObserver(ents => ents.forEach(en => {
          if (!en.isIntersecting) return;
          digestIO.unobserve(en.target);
          const p = byId.get(en.target.dataset.id);
          if (p) loadDiff(p);
        }), { rootMargin: "300px 0px" });
        need.forEach(n => digestIO.observe(n));
      } else need.forEach(n => { const p = byId.get(n.dataset.id); if (p) loadDiff(p); });
    }

    function openInViewer(p, tlId, isBack) {
      const prev = viewingId;
      viewingId = p.id;
      viewingTl = tlId || (store.state.timelines.find(t => (store.cache[t.id] || []).some(x => x.id === p.id)) || {}).id || null;
      if (store.isUnread(p)) store.markRead([p]);
      schedule("read", [prev, p.id].filter(Boolean));
      viewer().open(p, viewingTl, isBack);
      // 開いたカードが列の中で見えるようにする
      requestAnimationFrame(() => {
        const card = boardEl.querySelector(`.col[data-tl="${cssId(viewingTl || "")}"] .card[data-id="${cssId(p.id)}"]`);
        if (card) card.scrollIntoView({ block: "nearest", inline: "nearest" });
      });
    }
    boardEl.addEventListener("keydown", e => {
      if (viewingId && viewerObj) { viewerObj.onKey(e); return; }
      if (digestOpen && e.key === "Escape" && !(e.target && e.target.matches && e.target.matches("input"))) { e.preventDefault(); setDigest(false); }
    });
    document.addEventListener("keydown", e => { if (viewingId && viewerObj && e.key === "Escape") viewerObj.onKey(e); });

    // ページ名の絞り込み(全グループ共通・保存しない)。空白区切りはすべて含むものだけ
    let query = "", terms = [];
    const norm = v => String(v || "").normalize("NFKC").toLowerCase();
    // ページ名と更新者(表示名・ID)のどちらかに含まれていれば一致。空白区切りの語はすべて含むものだけ
    // 例: 「佐藤 仕様」= 佐藤さんが更新した、名前に「仕様」を含むページ
    const editorText = p => {
      const e = p.editor || {}, name = store.displayName(e);
      const b = p.by ? `${p.by.displayName || ""} ${(p.by.displayName || "").replace(/\s+/g, "")} ${p.by.username || ""}` : "";
      return norm(`${name} ${name.replace(/\s+/g, "")} ${e.username || ""} ${b}`);   // 指定した人の更新でも引っかかるように
    };
    const matches = p => !terms.length || terms.every(t => norm(store.titleOf(p)).includes(t) || editorText(p).includes(t));
    function highlight(title) {
      if (!terms.length) return esc(title);
      const n = norm(title);
      // NFKC で長さが変わる文字があるときは強調せずにそのまま出す
      if (n.length !== String(title).length) return esc(title);
      const hit = new Array(n.length).fill(false);
      terms.forEach(t => { let i = n.indexOf(t); while (i >= 0) { for (let k = i; k < i + t.length; k++) hit[k] = true; i = n.indexOf(t, i + 1); } });
      let out = "", on = false;
      for (let i = 0; i < title.length; i++) {
        if (hit[i] !== on) { out += hit[i] ? "<mark>" : "</mark>"; on = hit[i]; }
        out += esc(title[i]);
      }
      return out + (on ? "</mark>" : "");
    }

    // カテゴリ(行)に含まれる全タイムラインのページを重複なしで集める
    function pagesOfRow(tls) {
      const map = new Map();
      tls.forEach(t => (store.cache[t.id] || []).forEach(p => map.set(p.id, p)));
      return Array.from(map.values());
    }

    function rowTimelines(rowId) {
      return rowId === "__loose__" ? store.state.timelines.filter(t => !t.categoryId) : store.state.timelines.filter(t => t.categoryId === rowId);
    }

    function busyHtml(n, total) {
      return n ? `<span class="status"><span class="spin" aria-hidden="true"></span>取得中 ${total - n}/${total}</span>` : "";
    }

    function barSummary() {
      const tls = store.state.timelines;
      const totalUnread = store.allPages().filter(store.isUnread).length;
      return `未読 <b class="num">${totalUnread}</b> 件 ${busyHtml(store.busyCount(), tls.length)}`;
    }

    // 列の表示: 未読(新規＋更新) / 新規の未読 / 更新された未読 / すべて
    const viewOf = tl => tl.view || (tl.unreadOnly === false ? "all" : "unread");
    function inView(tl, p) {
      const v = viewOf(tl);
      if (v === "all") return true;
      // 小窓で表示中のページは、未読の表示でも残す(小窓で別のページに移るか閉じると消える)
      if (viewingId && p.id === viewingId) return true;
      if (!store.isUnread(p)) return false;
      if (v === "new") return !store.isUpdated(p);
      if (v === "updated") return store.isUpdated(p);
      return true;
    }

    // 「既読のグループを隠す」: 取得済みで未読が0件の列を出さない(取得前・取得エラーの列は出す)
    const hideEmpty = () => !!store.state.display.hideEmpty;
    function colHidden(tl) {
      if (!hideEmpty()) return false;
      const cached = store.cache[tl.id];
      if (!cached) return false;
      if (store.status[tl.id] === "error" && !cached.length) return false;
      if (viewingId && cached.some(p => p.id === viewingId)) return false;
      return !cached.some(store.isUnread);
    }

    function hitSummary() {
      if (!terms.length) return "";
      // 各列に実際に表示されているページ(重複なし)の数
      const ids = new Set();
      store.state.timelines.forEach(t => (store.cache[t.id] || []).forEach(p => {
        if (matches(p) && inView(t, p)) ids.add(p.id);
      }));
      return `<span class="num">${ids.size}</span> 件一致`;
    }

    function rowSummary(tls) {
      const unread = pagesOfRow(tls).filter(store.isUnread).length;
      const busy = tls.filter(t => store.isBusy(t.id)).length;
      const loadedAny = tls.some(t => store.cache[t.id]);
      const count = (!loadedAny && busy) ? `<b class="num zero">–</b>` : `<b class="num ${unread ? "" : "zero"}">${unread}</b>`;
      return `未読 ${count} 件 ${busy ? `<span class="status"><span class="spin" aria-hidden="true"></span>取得中</span>` : ""}`;
    }

    // 取得の進み具合はその列と集計だけを差し替える(全体を描き直さない)
    let pendingFull = false, raf = 0;
    const pendingCols = new Set();
    let digestDirty = false;
    function schedule(why, id) {
      // 変更点の一覧を開いている間は、既読と設定の変化だけで描き直す(裏の取得・確認では一覧を動かさない。読んでいる最中にちらつかないように)
      if (digestOpen) {
        if (why === "read" || why === "state") digestDirty = true;
        if (!raf) raf = (window.requestAnimationFrame || setTimeout)(flushRender);
        return;
      }
      // 保存の完了はバーの「保存できませんでした」表示だけ更新する(タイムライン全体は描き直さない)
      if (why === "saved") { if (!raf) raf = (window.requestAnimationFrame || setTimeout)(flushRender); return; }
      if (why === "read" && Array.isArray(id)) {
        // 既読の変化は、そのページを含む列だけ描き直す(ボード全体は描き直さない)
        const ids = new Set(id);
        store.state.timelines.forEach(t => {
          if (!(store.cache[t.id] || []).some(p => ids.has(p.id))) return;
          const shown = !!boardEl.querySelector(`.col[data-tl="${cssId(t.id)}"]`);
          // 列が出る・消えるなら全体を描き直す(隠す設定・タブ)
          if (shown !== wantShown(t)) pendingFull = true;
          else if (shown) pendingCols.add(t.id);
        });
        if (!raf) raf = (window.requestAnimationFrame || setTimeout)(flushRender);
        return;
      }
      const tlOf = id && store.state.timelines.find(t => t.id === id);
      const colShownNow = id && !!boardEl.querySelector(`.col[data-tl="${cssId(id)}"]`);
      if (tlOf && (why === "status" || why === "pages") && colShownNow !== wantShown(tlOf)) pendingFull = true;
      else if (id && (why === "status" || why === "progress" || why === "pages") && colShownNow) pendingCols.add(id);
      else if (id && (why === "status" || why === "progress" || why === "pages")) { /* 折りたたみ中の列: 集計だけ */ }
      else pendingFull = true;
      if (!raf) raf = (window.requestAnimationFrame || setTimeout)(flushRender);
    }
    function flushRender() {
      raf = 0;
      if (digestOpen) {
        pendingFull = false; pendingCols.clear();
        if (digestDirty) { digestDirty = false; render(); } else updateSummaries();
        if (viewerObj && viewingId) viewerObj.refresh();
        return;
      }
      if (pendingFull) { pendingFull = false; pendingCols.clear(); render(); return; }
      pendingCols.forEach(updateCol);
      pendingCols.clear();
      updateSummaries();
      if (viewerObj && viewingId) viewerObj.refresh();
    }
    function updateCol(id) {
      const tl = store.state.timelines.find(t => t.id === id);
      const col = boardEl.querySelector(`.col[data-tl="${cssId(id)}"]`);
      if (!tl || !col) return;
      const sc = scrollParent(host);
      const pageTop = sc ? sc.scrollTop : 0;
      const body = col.querySelector(".col-body");
      const top = body ? body.scrollTop : 0;
      // 押したボタンが消えてもフォーカスが先頭へ飛ばないよう、同じ位置の次のボタンへ移す
      const active = shadow.activeElement;
      let focusIdx = -1;
      if (active && col.contains(active)) {
        const marks = Array.from(col.querySelectorAll(".card .mark"));
        focusIdx = Math.max(0, marks.indexOf(active));
      }
      // 列の要素自体は残して中身だけ入れ替える(横スクロールのスナップ位置が先頭に戻らないように)
      const rowEl = col.parentElement;
      const left = rowEl ? rowEl.scrollLeft : 0;
      const tmp = document.createElement("div");
      tmp.innerHTML = renderCol(tl);
      const fresh = tmp.firstElementChild;
      col.className = fresh.className;
      col.setAttribute("aria-busy", fresh.getAttribute("aria-busy"));
      col.setAttribute("aria-label", fresh.getAttribute("aria-label"));
      col.setAttribute("style", fresh.getAttribute("style"));
      col.setAttribute("title", fresh.getAttribute("title"));
      col.replaceChildren.apply(col, Array.from(fresh.childNodes));
      if (rowEl && rowEl.scrollLeft !== left) rowEl.scrollLeft = left;
      const nc = col;
      const nb = nc && nc.querySelector(".col-body");
      if (nb) nb.scrollTop = top;
      if (nc && focusIdx >= 0) {
        const marks = nc.querySelectorAll(".card .mark");
        const target = marks[Math.min(focusIdx, marks.length - 1)] || nb;
        if (target) target.focus({ preventScroll: true });
      }
      if (sc && sc.scrollTop !== pageTop) sc.scrollTop = pageTop;
    }
    function updateFavicon() {
      if (!opts.favicon) return;
      const unread = store.allPages().filter(store.isUnread);
      const hasNew = unread.some(p => !store.isUpdated(p));
      const d = store.state.display;
      setFavicon(!unread.length ? null : hasNew ? (d.unreadColor || FAVICON_DEF.unread) : (d.updatedColor || FAVICON_DEF.updated));
    }
    function updateSummaries() {
      updateFavicon();
      observeCardDiffs();
      const bar = boardEl.querySelector('[data-sum="bar"]');
      if (bar) bar.innerHTML = barSummary();
      const hits = boardEl.querySelector('[data-sum="hits"]');
      if (hits) hits.innerHTML = hitSummary();
      const dg = barEl.querySelector('[data-act="digest"]');
      if (dg) { dg.setAttribute("aria-pressed", String(digestOpen)); dg.title = digestOpen ? "グループの表示に戻る(Esc)" : "未読のページの変更点を一覧で見る"; }
      const he = barEl.querySelector('[data-act="hide-empty"]');
      if (he) {
        const on = hideEmpty();
        he.setAttribute("aria-pressed", String(on));
        he.title = on ? "既読のグループも表示する" : "既読のグループ(未読が0件の列)を隠す";
      }
      const err = boardEl.querySelector('[data-sum="err"]');
      if (err) err.textContent = store.saveError ? `保存できませんでした: ${store.saveError}` : store.syncError ? store.syncError : "";
      const stamp = boardEl.querySelector('[data-sum="stamp"]');
      if (stamp) stamp.title = store.sync.pending ? `同期ページに未送信: ${store.sync.pending} 個` : "";
      if (stamp && store.syncing) stamp.textContent = store.sync.job === "書き込み" ? "同期中(書き込み)…" : "同期中…";
      else if (stamp && store.fetchedAt) stamp.textContent = `${store.fetchedAt.getHours()}:${String(store.fetchedAt.getMinutes()).padStart(2, "0")} 更新`;
      renderLinks();
      renderTabs();
      rowsOf(store.state).forEach(row => {
        const id = row.cat ? row.cat.id : "__loose__";
        const el = boardEl.querySelector(`[data-sum="${cssId(id)}"]`);
        if (el) el.innerHTML = rowSummary(row.tls);
        const btn = boardEl.querySelector(`[data-act="read-row"][data-row="${cssId(id)}"]`);
        if (btn) btn.disabled = !pagesOfRow(row.tls).some(p => store.isUnread(p) && matches(p));
      });
    }

    function render() {
      boardEl.querySelectorAll(".col-body").forEach(b => { colScroll[b.dataset.tl] = b.scrollTop; });
      boardEl.querySelectorAll(".cols").forEach(c => { rowScroll[c.dataset.row] = c.scrollLeft; });
      if (store.error) { barEl.hidden = true; rowsEl.innerHTML = `<div class="state-msg error">読み込みできませんでした: ${esc(store.error)}</div>`; return; }
      if (!store.ready) { barEl.hidden = true; rowsEl.innerHTML = `<div class="state-msg">読み込み中…</div>`; return; }
      barEl.hidden = false;
      rowsEl.hidden = digestOpen; digestEl.hidden = !digestOpen;
      if (digestOpen) {
        const sc0 = scrollParent(host), top0 = sc0 ? sc0.scrollTop : 0;
        const hadFocus0 = !!shadow.activeElement;
        applyStateColors(root, store.state.display);
        if (viewerObj && viewingId) viewerObj.refresh();
        renderDigest();
        // 押したボタンが描き直しで消えても、フォーカスをマクロの中に残す(Confluence のショートカットを動かさない)
        if (hadFocus0 && !shadow.activeElement) digestEl.focus({ preventScroll: true });
        updateSummaries();
        if (sc0 && sc0.scrollTop !== top0) sc0.scrollTop = top0;
        return;
      }

      const tls = store.state.timelines;
      const rows = rowsOf(store.state);
      const stamp = store.fetchedAt ? `${store.fetchedAt.getHours()}:${String(store.fetchedAt.getMinutes()).padStart(2, "0")} 更新` : "";
      const catCount = store.state.categories.length;

      let html = "";

      if (!tls.length && !catCount && store.sync.initial) {
        html += `<div class="empty-board"><b>同期ページから設定と既読を読み込んでいます</b>このブラウザで初めて開いたときだけです。同期ページが重いと数十秒かかることがあります。</div>`;
      } else if (!tls.length && !catCount) {
        html += `<div class="empty-board"><b>タイムラインがまだありません</b>グループ設定マクロでスペースや編集者を選んでタイムラインを追加してください。</div>`;
      } else {
        if (tabMode()) {
          // タブ表示: 選んでいるカテゴリだけを描く
          const row = currentRow(rows);
          if (!row) html = `<div class="all-hidden"><b>未読のグループはありません</b></div>`;
          else html = renderRow(row, true) || `<div class="all-hidden"><b>このカテゴリの未読はなくなりました</b>${rows.some(r => rowIdOf(r) !== activeRow && rowEnabled(r)) ? `<button type="button" data-act="next-tab">未読のある次のカテゴリへ</button>` : ""}</div>`;
        } else {
          store.focusRow = null;
          html += rows.map(r => renderRow(r, false)).join("");
          if (hideEmpty() && !html.trim()) {
            html = `<div class="all-hidden"><b>未読のグループはありません</b></div>`;
          }
        }
      }
      const sc = scrollParent(host);
      const pageTop = sc ? sc.scrollTop : 0;
      const hadFocus = !!shadow.activeElement;
      applyStateColors(root, store.state.display);
      if (viewerObj) { viewerObj.setTheme(store.state.display.theme); if (viewingId) viewerObj.refresh(); }
      rowsEl.innerHTML = html;
      // 描き直しで押したボタンが消えても、フォーカスをマクロの中に残す(ページ本体に落ちると Confluence のショートカットが動く)
      if (hadFocus && !shadow.activeElement) rowsEl.focus({ preventScroll: true });
      updateSummaries();
      if (!stamp && !store.syncing) boardEl.querySelector('[data-sum="stamp"]').textContent = "";
      if (sc && sc.scrollTop !== pageTop) sc.scrollTop = pageTop;

      boardEl.querySelectorAll(".col-body").forEach(b => { if (colScroll[b.dataset.tl]) b.scrollTop = colScroll[b.dataset.tl]; });
      boardEl.querySelectorAll(".cols").forEach(c => { if (rowScroll[c.dataset.row]) c.scrollLeft = rowScroll[c.dataset.row]; });
    }

    function renderRow(row, asTab) {
      const rowId = row.cat ? row.cat.id : "__loose__";
      // 隠す設定のとき: 未読のない列を外し、列が1つも残らないカテゴリは行ごと出さない
      if (hideEmpty()) {
        const vis = row.tls.filter(t => !colHidden(t));
        if (!vis.length) return "";
        row = Object.assign({}, row, { tls: vis });
      }
      const onlyRow = asTab || (!row.cat && !store.state.categories.length); // タブ表示・カテゴリ未使用なら見出しを出さない
      const collapsed = asTab ? false : (row.cat ? row.cat.collapsed : looseCollapsed);
      const unread = pagesOfRow(row.tls).filter(p => store.isUnread(p) && matches(p)).length;
      const name = row.cat ? row.cat.name : "未分類";

      const cols = row.tls.length
        ? `<div class="cols" data-row="${rowId}" style="height:${colHeight()}px; --col-w:${colWidth()}px">${row.tls.map(renderCol).join("")}</div>`
        : `<div class="row-empty">このカテゴリにはまだタイムラインがありません。グループ設定でタイムラインのカテゴリを「${esc(name)}」にすると、ここに並びます。</div>`;

      if (onlyRow) return `<div class="row">${cols}</div>`;

      return `
        <section class="row ${row.cat ? "" : "loose"} ${collapsed ? "collapsed" : ""}" aria-label="${esc(name)}">
          <div class="row-head">
            <button type="button" class="row-toggle" data-act="toggle-row" data-row="${rowId}" aria-expanded="${!collapsed}">
              <span class="caret" aria-hidden="true">▼</span>${esc(name)}
            </button>
            <span class="row-meta" data-sum="${rowId}">${rowSummary(row.tls)}</span>
            <span class="spacer"></span>
            <button type="button" class="mark all" data-act="read-row" data-row="${rowId}" ${unread ? "" : "disabled"} title="${terms.length ? "このカテゴリの一致したページをすべて既読にする" : "このカテゴリをすべて既読にする"}" aria-label="${esc(name)}をすべて既読にする">${CHECK_SVG}</button>
          </div>
          ${collapsed ? "" : cols}
        </section>`;
    }

    function skeleton(n) {
      let h = "";
      for (let i = 0; i < n; i++) h += `<div class="skel-card" aria-hidden="true"><span class="skel-dot"></span><div><div class="skel t"></div><div class="skel m"></div></div></div>`;
      return h;
    }

    // 列に並べるカード(新しい順・表示の切り替えと検索を反映)
    function colList(tl) {
      const all = (store.cache[tl.id] || []).slice().sort((a, b) => timeOf(b) - timeOf(a));
      return { all, list: all.filter(p => inView(tl, p) && matches(p)) };
    }

    function renderCol(tl) {
      const st = store.status[tl.id];
      const cached = store.cache[tl.id];
      const cl = colList(tl), all = cl.all, list = cl.list;
      const unread = all.filter(store.isUnread);
      const view = viewOf(tl);
      const visUnread = list.filter(store.isUnread);
      const nNew = unread.filter(p => !store.isUpdated(p)).length, nUpd = unread.length - nNew;
      const busy = st === "queued" || st === "loading";
      const fetched = store.progress[tl.id] || 0;

      // 右上: 取得状態 or 未読数
      let head;
      if (st === "queued") head = `<span class="status wait" title="他の列の取得が終わるのを待っています"><span class="spin wait" aria-hidden="true"></span>待機中</span>`;
      else if (st === "loading") head = `<span class="status"><span class="spin" aria-hidden="true"></span>${fetched ? `取得中 ${fetched}件` : "取得中"}</span>`;
      else if (st === "error" && !all.length) head = `<span class="status err">取得エラー</span>`;
      else head = unread.length
        ? `<span class="col-counts" title="未読 ${unread.length} 件(新規 ${nNew} 件・更新 ${nUpd} 件)">${nNew ? `<span class="col-count num" aria-label="新規の未読 ${nNew} 件">${nNew}</span>` : ""}${nUpd ? `<span class="col-count num upd" aria-label="更新された未読 ${nUpd} 件">${nUpd}</span>` : ""}</span>`
        : `<span class="col-count num zero" title="未読はありません">0</span>`;

      let body;
      if (!cached && st === "queued") body = skeleton(3);
      else if (!cached && st === "loading") body = skeleton(4);
      else if (st === "error" && !all.length) body = `<div class="state-msg error">取得できませんでした<br>${esc(store.errors[tl.id])}</div>`;
      else if (!list.length && terms.length && all.length) body = `<div class="state-msg">「${esc(query)}」に一致する${{ unread: "未読の", new: "新規の未読の", updated: "更新された未読の", all: "" }[view]}ページはありません</div>`;
      else if (!list.length) body = busy ? skeleton(2) : `<div class="state-msg">${all.length ? { unread: "未読はありません", new: "新規の未読はありません", updated: "更新された未読はありません" }[view] : `直近${opts.days}日の更新はありません`}</div>`;
      else {
        const n = shownOf(tl.id);
        body = list.slice(0, n).map(p => renderCard(p)).join("");
        if (list.length > n) body += `<div class="more-cards" data-more="${tl.id}"><button type="button" data-act="more" data-tl="${tl.id}">さらに表示(残り <span class="num">${list.length - n}</span> 件)</button></div>`;
      }

      let foot = "";
      if (busy && cached && all.length) foot = `<div class="more"><span class="spin ${st === "queued" ? "wait" : ""}" aria-hidden="true"></span>${st === "queued" ? "再取得を待機中" : (fetched ? `さらに取得中(${fetched}件まで受信)` : "最新を取得中")}</div>`;
      if (st === "error" && all.length) foot += `<div class="note-line err">再取得できませんでした: ${esc(store.errors[tl.id])}。前回の結果を表示しています</div>`;
      if (!busy && store.truncated[tl.id]) foot += `<div class="note-line limit">上限に達しました</div>`;
      if (store.checking[tl.id]) foot += `<div class="more"><span class="spin wait" aria-hidden="true"></span>編集者の更新を確認中(残り ${store.checking[tl.id]} 件)</div>`;
      if (!busy && store.source.historyOff && tl.editors.length && tl.editorMode !== "last") foot += `<div class="note-line">版の履歴を読めないため、最後に更新した人だけで絞っています</div>`;

      return `
        <section class="col ${busy ? "busy" : ""}" data-tl="${tl.id}" aria-label="${esc(tl.name)}" aria-busy="${busy}" style="--bar:${barColor(tl.color) || "var(--line)"}" title="${esc(describe(tl, store.nameOf))}">
          <div class="col-head">
            <span class="col-name">${esc(tl.name)}</span>
            ${head}
          </div>
          <div class="col-tools">
            <span class="seg" role="group" aria-label="表示">
              <button type="button" data-act="filter" data-tl="${tl.id}" data-v="unread" aria-pressed="${view === "unread"}" title="未読(新規と更新) ${unread.length} 件">未読</button>
              <button type="button" class="vdot new" data-act="filter" data-tl="${tl.id}" data-v="new" aria-pressed="${view === "new"}" title="新規の未読 ${nNew} 件" aria-label="新規の未読 ${nNew} 件"><i aria-hidden="true"></i></button>
              <button type="button" class="vdot upd" data-act="filter" data-tl="${tl.id}" data-v="updated" aria-pressed="${view === "updated"}" title="更新された未読 ${nUpd} 件" aria-label="更新された未読 ${nUpd} 件"><i aria-hidden="true"></i></button>
              <button type="button" data-act="filter" data-tl="${tl.id}" data-v="all" aria-pressed="${view === "all"}" title="既読も含めてすべて">すべて <span class="num">${all.length}</span></button>
            </span>
            <span class="spacer"></span>
            <button type="button" class="mark all" data-act="refresh" data-tl="${tl.id}" title="この列を更新(新しい更新を取得)" aria-label="${esc(tl.name)}を更新" ${busy ? "disabled" : ""}>${REFRESH_SVG}</button>
            <button type="button" class="mark all" data-act="read-col" data-tl="${tl.id}" ${visUnread.length ? "" : "disabled"} title="${terms.length ? "この列の一致したページをすべて既読にする" : "この列をすべて既読にする"}" aria-label="${esc(tl.name)}をすべて既読にする">${CHECK_SVG}</button>
          </div>
          <div class="col-body" data-tl="${tl.id}" tabindex="-1">${body}${foot}</div>
        </section>`;
    }

    function renderCard(p, quiet) {
      const unread = store.isUnread(p), upd = store.isUpdated(p);
      const cls = upd ? "updated" : unread ? "unread" : "read";
      const r = store.readEntry(p);
      const isComment = p.kind === "comment";
      const title = store.titleOf(p);
      // 登場アニメーションは、初めて表示するカード(または新しい版)にだけ付ける。
      // 既読の切り替えやカテゴリの開閉で描き直しても、同じカードは動かさない
      const seenKey = p.id + ":" + p.version;
      // 列を下へスクロールして続きを描くとき(quiet)は動かさない
      const enter = !quiet && !seenCards.has(seenKey);
      seenCards.add(seenKey);
      const ver = upd ? `<span class="chip upd" title="前に読んだ版 → 現在の版">v${r.v}→v${p.version}</span>` : isComment ? "" : `<span class="num">v${p.version}</span>`;
      const imp = store.isImportant(p);
      return `
        <article class="card ${cls} ${isComment ? "comment" : ""} ${imp ? "important" : ""} ${enter ? "enter" : ""} ${p.id === viewingId ? "viewing" : ""}" data-id="${esc(p.id)}">
          <span class="dot" aria-hidden="true"></span>
          <div style="min-width:0">
            ${imp ? `<span class="prio" title="重要な更新者が更新しました">優先度：高</span>` : ""}
            ${isComment ? `<span class="kind-ic comment" title="コメント" role="img" aria-label="コメント">${COMMENT_SVG}</span>` : ""}
            ${store.source.demo
              ? `<a href="#page-${esc(p.id)}" data-page="${esc(p.id)}">${highlight(title)}</a>`
              : `<a href="${esc(p.url)}" target="_blank" rel="noopener" data-page="${esc(p.id)}">${highlight(title)}</a>`}
            ${isComment && p.excerpt ? `<div class="excerpt">${esc(p.excerpt)}</div>` : ""}
            ${cardDiffHtml(p)}
            <div class="meta">
              <span>${highlight(store.displayName(p.editor))}</span>
              <span>${esc(relTime(p.updatedAt))}</span>
              ${ver}
            </div>
            ${p.by && p.by.username !== p.editor.username ? `<div class="meta by" title="グループで指定した人の、期間内で最後の更新">${PEN_SVG}<span>${highlight(p.by.displayName || p.by.username)}</span><span>${esc(relTime(p.by.at))}に更新</span></div>` : ""}
          </div>
          ${unread
            ? `<button type="button" class="mark" data-act="mark-read" data-page="${esc(p.id)}" title="開かずに既読にする" aria-label="「${esc(title)}」を開かずに既読にする">${CHECK_SVG}</button>`
            : `<button type="button" class="mark undo" data-act="mark-unread" data-page="${esc(p.id)}" title="未読に戻す" aria-label="「${esc(title)}」を未読に戻す"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="8" cy="8" r="4.5"/></svg></button>`}
        </article>`;
    }

    boardEl.addEventListener("click", e => {
      const a = e.target.closest("a[data-page]");
      if (a) {
        const p = store.allPages().find(x => x.id === a.dataset.page);
        if (store.source.demo) e.preventDefault(); // デモには開くページがない
        // 普通のクリックは小窓で開く。Ctrl / ⌘ / Shift を押しながらのクリックは、これまでどおり新しいタブ
        const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
        if (p && plain && useViewer()) {
          e.preventDefault();
          const col = a.closest(".col") || a.closest(".dg-item");
          openInViewer(p, col && col.dataset.tl);
          return;
        }
        if (p && store.isUnread(p)) store.markRead([p]);
        return;
      }
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      const tl = store.state.timelines.find(t => t.id === btn.dataset.tl);
      switch (btn.dataset.act) {
        case "refresh-all": store.fetchAll(); break;   // 差分だけ(全件の取り直しは6時間ごと・設定画面から)
        case "hide-empty": store.setDisplay({ hideEmpty: !hideEmpty() }); break;
        case "digest": setDigest(!digestOpen); break;
        case "cd-more": { const id = btn.dataset.page; if (cardExpanded.has(id)) cardExpanded.delete(id); else cardExpanded.add(id); patchCardDiffs(id); break; }
        case "dg-more": { const id = btn.dataset.page; if (digestExpanded.has(id)) digestExpanded.delete(id); else digestExpanded.add(id); render(); break; }
        case "dg-retry": { const k = btn.dataset.key; digestCache.delete(k); render(); break; }
        case "more": if (tl) showMore(tl.id); break;
        case "search-clear": setQuery(""); searchIn.focus({ preventScroll: true }); break;
        case "mark-read":
        case "mark-unread": {
          const p = store.allPages().find(x => x.id === btn.dataset.page);
          if (!p) break;
          const toRead = btn.dataset.act === "mark-read";
          if (toRead) store.markRead([p]); else store.markUnread([p]);
          break;
        }
        case "refresh": if (tl) store.fetchOne(tl); break;
        case "toggle-row": {
          const id = btn.dataset.row;
          if (id === "__loose__") { looseCollapsed = !looseCollapsed; render(); }
          else { const c = store.state.categories.find(x => x.id === id); if (c) store.updateCategory(id, { collapsed: !c.collapsed }); }
          break;
        }
        case "tab": if (!btn.disabled) selectRow(btn.dataset.row); break;
        case "next-tab": {
          const rows = rowsOf(store.state), i = rows.findIndex(r => rowIdOf(r) === activeRow);
          const next = rows.slice(i + 1).concat(rows.slice(0, Math.max(0, i))).find(rowEnabled);
          if (next) selectRow(rowIdOf(next));
          break;
        }
        case "read-row": {
          const id = btn.dataset.row;
          const targets = pagesOfRow(rowTimelines(id)).filter(p => store.isUnread(p) && matches(p));
          if (!targets.length) break;
          const c = store.state.categories.find(x => x.id === id);
          const snap = store.markRead(targets);
          toast(`「${c ? c.name : "未分類"}」の ${targets.length} 件を既読にしました`, () => store.restoreRead(snap));
          break;
        }
        case "filter": if (tl) { delete colShown[tl.id]; const v = btn.dataset.v; store.updateTimeline(tl.id, { view: v, unreadOnly: v !== "all" }); } break;
        case "read-col": {
          if (!tl) break;
          const targets = (store.cache[tl.id] || []).filter(p => store.isUnread(p) && matches(p) && inView(tl, p));
          if (!targets.length) break;
          const snap = store.markRead(targets);
          toast(`「${tl.name}」の ${targets.length} 件を既読にしました`, () => store.restoreRead(snap));
          break;
        }
      }
    });

    // グループ(列)の上にカーソルがある間は、ページをスクロールさせない。
    // ・列の中身はスクロールできる範囲だけ動き、端に着いてもページへは伝えない
    // ・列の見出しや操作部分の上でホイールを回したときも、列の中身をスクロールする
    // ページのスクロールは、列の外(カテゴリの見出しや列の間など)にカーソルがあるときと、列の中身がスクロールしないとき
    boardEl.addEventListener("wheel", e => {
      const col = e.target.closest && e.target.closest(".col");
      if (!col || e.ctrlKey) return;                                   // 列の外・拡大縮小はそのまま
      // 横スクロール(トラックパッドの横移動・Shift+ホイール)は、列の上でも大カテゴリの行を横に動かす
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) return;
      const body = col.querySelector(".col-body");
      // 列の中身がスクロールしない(カードが少ない・「未読はありません」等の表示だけ)ときは、列の上でもページをスクロールする
      // 判定はホイールを回した時点の列の状態で行う
      if (!body || body.scrollHeight <= body.clientHeight + 1) return;
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * body.clientHeight : e.deltaY;
      const canDown = body.scrollTop + body.clientHeight < body.scrollHeight - 1;
      const canUp = body.scrollTop > 0;
      const inBody = body.contains(e.target);
      if (inBody && ((dy > 0 && canDown) || (dy < 0 && canUp))) return; // 列の中身の通常スクロール
      e.preventDefault();                                              // ページへは伝えない
      if (!inBody && ((dy > 0 && canDown) || (dy < 0 && canUp))) body.scrollTop += dy;
    }, { passive: false });

    // 検索: 入力のたびに列の中身だけ差し替える(列やスクロール位置はそのまま)
    function setQuery(v) {
      if (searchIn.value !== v) searchIn.value = v;
      const q = v.trim();
      if (q === query) return;
      query = q;
      terms = norm(q).split(/\s+/).filter(Boolean);
      searchClear.hidden = !v;
      boardEl.classList.toggle("searching", !!terms.length);
      store.state.timelines.forEach(t => {
        delete colShown[t.id];
        const b = boardEl.querySelector(`.col-body[data-tl="${cssId(t.id)}"]`);
        if (b) b.scrollTop = 0;
        updateCol(t.id);
      });
      updateSummaries();
    }
    let composing = false;
    searchIn.addEventListener("compositionstart", () => { composing = true; });
    searchIn.addEventListener("compositionend", () => { composing = false; setQuery(searchIn.value); });
    searchIn.addEventListener("input", () => { if (!composing) setQuery(searchIn.value); else searchClear.hidden = !searchIn.value; });
    searchIn.addEventListener("keydown", e => {
      if (e.key === "Escape" && searchIn.value) { e.preventDefault(); setQuery(""); }
    });

    // 列の下端近くまでスクロールしたら、続きのカードを描く
    function showMore(id) {
      const tl = store.state.timelines.find(t => t.id === id);
      const body = boardEl.querySelector(`.col-body[data-tl="${cssId(id)}"]`);
      const more = body && body.querySelector(".more-cards");
      const from = shownOf(id);
      colShown[id] = from + CHUNK * 2;
      if (!tl || !more) { updateCol(id); return; }
      // 列全体は描き直さず、続きの分だけを末尾に足す(スクロール中の引っかかりを防ぐ)
      const list = colList(tl).list;
      const add = list.slice(from, colShown[id]);
      more.insertAdjacentHTML("beforebegin", add.map(p => renderCard(p, true)).join(""));
      observeCardDiffs();
      const rest = list.length - colShown[id];
      if (rest > 0) { const n = more.querySelector(".num"); if (n) n.textContent = rest; }
      else more.remove();
    }
    // 列の中をスクロールしている間は、その列のカードのホバー表示を止める
    // (カーソルの下を通るカードが次々に反応して描き直しが続き、スクロールが引っかかるのを防ぐ)
    let scrollingCol = null, scrollEndTimer = 0;
    boardEl.addEventListener("scroll", e => {
      const b = e.target;
      if (!b.classList || !b.classList.contains("col-body")) return;
      const col = b.parentElement;
      if (scrollingCol !== col) { if (scrollingCol) scrollingCol.classList.remove("scrolling"); scrollingCol = col; col.classList.add("scrolling"); }
      clearTimeout(scrollEndTimer);
      scrollEndTimer = setTimeout(() => { if (scrollingCol) scrollingCol.classList.remove("scrolling"); scrollingCol = null; }, 160);
    }, { capture: true, passive: true });

    let moreRaf = 0;
    boardEl.addEventListener("scroll", e => {
      const b = e.target;
      if (!b.classList || !b.classList.contains("col-body")) return;
      if (moreRaf) return;
      moreRaf = (window.requestAnimationFrame || setTimeout)(() => {
        moreRaf = 0;
        if (b.scrollTop + b.clientHeight > b.scrollHeight - 400 && b.querySelector(".more-cards")) showMore(b.dataset.tl);
      });
    }, { capture: true, passive: true });

    // ---- 上部のバー(未読数・検索)をスクロールしても画面の上に残す ----
    // Confluence 側の要素に overflow が付いていても効くよう、position: sticky ではなく
    // マクロが画面の上端を越えたらバーを fixed にする
    let stickyCache = { at: 0, v: 0 };
    function stickyTop() {
      if (opts.stickyTop != null) return opts.stickyTop;
      // スクロールのたびに調べると重いので、1秒に1回だけ調べ直す
      const now = Date.now();
      if (now - stickyCache.at < 1000) return stickyCache.v;
      stickyCache = { at: now, v: measureStickyTop() };
      return stickyCache.v;
    }
    function measureStickyTop() {
      // Confluence の上部ヘッダーが画面に固定されていれば、その下に付ける
      let top = 0;
      ["#header", "#main-header", ".aui-header"].forEach(sel => {
        const h = document.querySelector(sel);
        if (!h) return;
        const pos = getComputedStyle(h).position;
        if (pos !== "fixed" && pos !== "sticky") return;
        const r = h.getBoundingClientRect();
        if (r.top <= 0 && r.bottom > top) top = r.bottom;
      });
      return Math.round(top);
    }
    let stuck = false, barH = 0, stickRaf = 0;
    function updateStick() {
      stickRaf = 0;
      if (barEl.hidden) return;
      const top = stickyTop();
      const r = boardEl.getBoundingClientRect();
      if (!stuck) barH = barEl.offsetHeight;
      const want = r.top < top && r.bottom > top + barH + 24;
      if (want) {
        // 位置と幅は整数 px にする(小数だと Chrome で文字がにじむ)
        barEl.style.top = Math.round(top) + "px";
        barEl.style.left = Math.round(r.left) + "px";
        barEl.style.width = Math.round(r.width) + "px";
        if (!stuck) {
          barSpacer.style.height = barH + "px";
          barSpacer.hidden = false;
          barEl.classList.add("stuck");
          stuck = true;
        }
      } else if (stuck) {
        barEl.classList.remove("stuck");
        barEl.style.top = barEl.style.left = barEl.style.width = "";
        barSpacer.hidden = true;
        stuck = false;
      }
    }
    const requestStick = () => { if (!stickRaf) stickRaf = (window.requestAnimationFrame || setTimeout)(updateStick); };
    // どの要素がスクロールしても拾えるよう、capture で受ける
    document.addEventListener("scroll", requestStick, { capture: true, passive: true });
    window.addEventListener("resize", requestStick, { passive: true });
    store.on(requestStick);

    store.on(schedule);
    render();
    idle(() => store.init());
  }

  // ==========================================================================
  // SETTINGS (グループ設定)
  // ==========================================================================
  function mountSettings(el) {
    const opts = readOpts(el);
    const store = getStore(opts);
    // 設定ページにも同じアイコン(未読の点はタイムラインがあるページだけ)
    if (opts.favicon && !document.getElementById("cfr-favicon")) setFavicon(null);
    const { shadow, root } = setupShadow(el, opts);
    root.innerHTML = `<div class="settings"></div>`;
    const wrap = root.firstElementChild;
    const toast = makeToast(root);

    let selectedId = null;
    let draft = null;      // 編集中のタイムライン
    const isPanel = id => id === "__new__" || id === "__cats__" || id === "__display__";
    let dirty = false;
    let confirmDelete = false;
    let justSaved = false;
    let preview = { key: "", loading: false, pages: null, error: null };
    let previewTimer = null;

    function startEdit(tl) {
      userSearch = { q: "", loading: false, results: [], error: null, seq: userSearch ? userSearch.seq + 1 : 0 };
      selectedId = tl ? tl.id : null;
      draft = tl ? JSON.parse(JSON.stringify(tl)) : null;
      dirty = false; confirmDelete = false; justSaved = false;
      schedulePreview();
    }

    function newDraft(categoryId) {
      selectedId = "__new__";
      draft = { id: uid(), name: "", categoryId: categoryId || null, spaces: [], editors: [], editorMode: "period", labels: [], labelMatch: "any", color: null, editorNames: {}, includeComments: false, unreadOnly: true, view: "unread" };
      dirty = true; confirmDelete = false; justSaved = false;
      schedulePreview();
    }

    function schedulePreview() {
      clearTimeout(previewTimer);
      if (!draft) return;
      const key = JSON.stringify([draft.spaces, draft.editors, draft.match, draft.labels, draft.labelMatch, draft.includeComments]);
      if (key === preview.key && preview.pages) return;
      preview = { key, loading: true, pages: null, error: null };
      previewTimer = setTimeout(async () => {
        const snapshot = JSON.parse(JSON.stringify(draft));
        try {
          const pages = await store.preview(snapshot);
          if (preview.key === key) { preview.pages = pages; preview.loading = false; render(); }
        } catch (e) {
          if (preview.key === key) { preview.error = e.message; preview.loading = false; render(); }
        }
      }, 350);
    }

    function autoName(d) {
      const sp = d.spaces.length ? d.spaces.join("・") : "";
      const ed = d.editors.length ? d.editors.map(store.nameOf).join("・") : "";
      const lb = labelText(d);
      let base;
      if (sp && ed) base = `${sp} / ${ed}`;
      else if (sp) base = sp;
      else if (ed) base = `${ed}(横断)`;
      else base = lb ? "" : "すべての更新";
      return [base, lb].filter(Boolean).join(" ");
    }

    function render() {
      if (store.error) { wrap.innerHTML = `<div class="state-msg error">読み込みできませんでした: ${esc(store.error)}</div>`; return; }
      if (!store.ready) { wrap.innerHTML = `<div class="state-msg">読み込み中…</div>`; return; }

      const tls = store.state.timelines;
      if (!draft && !isPanel(selectedId)) {
        if (tls.length) startEdit(tls[0]); else newDraft(store.state.categories[0] && store.state.categories[0].id);
      }
      // 描き直してもページ位置とフォーカスが動かないよう、直前の状態を覚えておく
      const sc = scrollParent(el);
      const pageTop = sc ? sc.scrollTop : 0;
      const focusSel = focusSelector(shadow.activeElement);
      applyStateColors(root, store.state.display);
      const toastEl = wrap.querySelector(".toast");
      const hasCats = store.state.categories.length > 0;

      const itemHtml = (t, i, n) => {
        const k = kindOf(t);
        return `
          <div class="tl-item" role="button" tabindex="0" data-act="select" data-id="${t.id}" aria-current="${t.id === selectedId}" style="--bar:${barColor(t.color) || "transparent"}">
            <span class="n">${esc(t.name)}</span>
            <span class="ord">
              <button type="button" data-act="up" data-id="${t.id}" ${i === 0 ? "disabled" : ""} aria-label="左へ移動">↑</button>
              <button type="button" data-act="down" data-id="${t.id}" ${i === n - 1 ? "disabled" : ""} aria-label="右へ移動">↓</button>
            </span>
            <span class="d"><span class="kind ${k.key}">${esc(k.label)}</span> ・ ${esc(describe(t, store.nameOf))}</span>
          </div>`;
      };

      const listHtml = rowsOf(store.state).map(row => {
        const items = row.tls.map((t, i) => itemHtml(t, i, row.tls.length)).join("");
        if (!hasCats) return items;
        const catId = row.cat ? row.cat.id : "";
        return `
          <div class="cat-group">
            <div class="cat-head">
              <span class="cat-name ${row.cat ? "" : "loose"}">${esc(row.cat ? row.cat.name : "未分類")}</span>
              <span class="cat-n num">${row.tls.length}</span>
              <button type="button" class="ghost icon-btn" data-act="new" data-cat="${catId}" aria-label="${esc(row.cat ? row.cat.name : "未分類")}にタイムラインを追加" title="このカテゴリに追加">＋</button>
            </div>
            ${items || `<div class="cat-empty">タイムラインなし</div>`}
          </div>`;
      }).join("");

      wrap.innerHTML = `
        <div class="bar">
          <span class="ttl">グループ設定</span>
          <span class="total">大カテゴリはタイムラインの行、並び順は行の中の列の順番です。</span>
          <span class="spacer"></span>
          ${store.saveError ? `<span class="save-err">保存できませんでした: ${esc(store.saveError)}</span>` : ""}
        </div>
        <div class="set-grid">
          <div class="tl-list">
            ${listHtml}
            <button type="button" class="tl-add" data-act="new" data-cat="${hasCats ? store.state.categories[0].id : ""}" ${selectedId === "__new__" ? 'aria-current="true"' : ""}>＋ タイムラインを追加</button>
            <button type="button" class="tl-add cats" data-act="cats" ${selectedId === "__cats__" ? 'aria-current="true"' : ""}>大カテゴリを管理${hasCats ? `(${store.state.categories.length})` : ""}</button>
            <button type="button" class="tl-add cats" data-act="display" ${selectedId === "__display__" ? 'aria-current="true"' : ""}>表示・取得の設定</button>
          </div>
          <div class="editor">${selectedId === "__cats__" ? renderCats() : selectedId === "__display__" ? renderDisplay() : draft ? renderEditor() : ""}</div>
        </div>`;
      if (toastEl) wrap.appendChild(toastEl);
      if (focusSel) {
        const f = wrap.querySelector(focusSel);
        if (f) {
          f.focus({ preventScroll: true });
          if (f.tagName === "INPUT" && f.type !== "radio") { try { const n = f.value.length; f.setSelectionRange(n, n); } catch (e) {} }
        }
      }
      if (sc && sc.scrollTop !== pageTop) sc.scrollTop = pageTop;
    }

    // フォーカス中の要素を、描き直し後に同じ要素を探せるセレクターにする
    function focusSelector(a) {
      if (!a || !wrap.contains(a)) return null;
      if (a.id) return "#" + cssId(a.id);
      const d = a.dataset || {};
      if (!d.act) return null;
      let sel = `[data-act="${cssId(d.act)}"]`;
      if (d.v != null) sel += `[data-v="${cssId(d.v)}"]`;
      if (d.id != null) sel += `[data-id="${cssId(d.id)}"]`;
      if (d.cat != null) sel += `[data-cat="${cssId(d.cat)}"]`;
      if (d.key != null) sel += `[data-key="${cssId(d.key)}"]`;
      if (a.type === "radio") sel += `[value="${cssId(a.value)}"]`;
      return sel;
    }

    function renderEditor() {
      const d = draft;
      const isNew = selectedId === "__new__";
      const k = kindOf(d);
      // 候補は「グループに設定したことがあるスペース」と、いま選んでいるスペースだけ。ほかは検索で足す
      const knownSpaces = uniq(store.state.spaceHistory.map(x => x.key).concat(store.state.timelines.flatMap(t => t.spaces || []), d.spaces));
      // 候補チップ: これまでにグループへ追加したことがある人 + 今のグループの編集者
      const knownEditors = uniq(store.state.editorHistory.map(e => e.username)
        .concat(...store.state.timelines.map(t => t.editors))
        .concat(d.editors));
      const spaceName = key => { const s = store.spaces.find(x => x.key === key) || store.state.spaceHistory.find(x => x.key === key); return s ? s.name : ""; };

      let pv;
      if (preview.loading) pv = `<div class="head">プレビューを読み込み中…</div>`;
      else if (preview.error) pv = `<div class="head" style="color:var(--danger)">取得できませんでした: ${esc(preview.error)}</div>`;
      else if (preview.pages) {
        const pages = preview.pages;
        const un = pages.filter(store.isUnread).length;
        pv = `<div class="head"><span>直近${opts.days}日で <b class="num">${pages.length}</b> 件${pages.length >= store.limit() ? "以上" : ""} ・ 未読 <b class="num">${un}</b> 件${pages.length >= store.limit() ? "以上" : ""}</span><span class="kind ${k.key}">${esc(k.label)}</span></div>
          <ul>${pages.slice(0, 4).map(p => `<li><span>${esc(p.spaceKey)} ・ ${esc(store.displayName(p.editor))}${p.kind === "comment" ? " ・ コメント" : ""}</span>${esc(p.title)}</li>`).join("") || "<li>該当なし</li>"}</ul>`;
      } else pv = "";

      const cats = store.state.categories;
      return `
        <div class="field">
          <label for="cfr-cat">大カテゴリ</label>
          <div class="add-row">
            <select id="cfr-cat" class="text" data-field="category">
              <option value="" ${!d.categoryId ? "selected" : ""}>未分類</option>
              ${cats.map(c => `<option value="${esc(c.id)}" ${d.categoryId === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
            </select>
            <button type="button" data-act="cats">カテゴリを編集</button>
          </div>
          <span class="help">${cats.length ? "選んだカテゴリの行にこのタイムラインが並びます" : "カテゴリを作ると、タイムラインを行ごとに分けて表示できます"}</span>
        </div>

        <div class="field">
          <label for="cfr-name">タイムライン名</label>
          <input id="cfr-name" class="text" data-field="name" value="${esc(d.name)}" placeholder="${esc(autoName(d))}">
          <span class="help">空欄なら「${esc(autoName(d))}」になります</span>
        </div>

        <div class="field">
          <span class="lab">対象</span>
          <div class="chips" role="group" aria-label="対象">
            <button type="button" class="opt" disabled aria-pressed="true">ページ</button>
            <button type="button" class="opt" data-act="comments" aria-pressed="${!!d.includeComments}">コメントも含める</button>
          </div>
          <span class="help">オンにすると、条件に合うページへのコメントの追加・編集もこのグループに並びます。編集者の条件はコメントを書いた人で判定します</span>
        </div>

        <div class="field">
          <span class="lab">バーの色</span>
          <div class="swatches" role="group" aria-label="バーの色">
            <button type="button" class="sw none" data-act="color" data-v="" aria-pressed="${!d.color}" title="なし" aria-label="色なし"></button>
            ${BAR_COLORS.map(b => `<button type="button" class="sw" data-act="color" data-v="${b.key}" aria-pressed="${d.color === b.key}" title="${b.label}" aria-label="${b.label}" style="--c:${b.c}"></button>`).join("")}
          </div>
          <span class="help">タイムラインの列の上端に、この色のバーが付きます</span>
        </div>

        <div class="field">
          <span class="lab">スペース</span>
          <div class="chips" role="group" aria-label="スペース">
            <button type="button" class="opt" data-act="space-all" aria-pressed="${!d.spaces.length}">すべてのスペース</button>
            ${knownSpaces.map(key => `<button type="button" class="opt" data-act="space" data-v="${esc(key)}" aria-pressed="${d.spaces.includes(key)}">${esc(key)}${spaceName(key) ? `<span class="sub">${esc(spaceName(key))}</span>` : ""}</button>`).join("")}
          </div>
          <div class="user-search">
            <input id="cfr-space-q" class="text" type="search" autocomplete="off" placeholder="スペースを名前・キーで検索して追加" value="${esc(spaceQ)}" aria-describedby="cfr-space-help">
            <div class="user-results space-results" role="listbox" aria-label="スペースの検索結果">${spaceResultsHtml()}</div>
          </div>
          <span class="help" id="cfr-space-help">上の候補は、これまでにグループへ設定したことがあるスペースです。新しいスペースは検索して追加してください。見つからないときはスペースキーを入力して Enter で追加します</span>
        </div>

        <div class="field">
          <span class="lab">編集者</span>
          <div class="chips" role="group" aria-label="編集者">
            <button type="button" class="opt" data-act="editor-all" aria-pressed="${!d.editors.length}">全員</button>
            ${knownEditors.map(u => `<button type="button" class="opt" data-act="editor" data-v="${esc(u)}" aria-pressed="${d.editors.includes(u)}">${store.nameOf(u) !== u ? `${esc(store.nameOf(u))}<span class="sub">${esc(u)}</span>` : esc(u)}</button>`).join("")}
          </div>
          <div class="user-search">
            <input id="cfr-user-q" class="text" type="search" autocomplete="off" placeholder="Confluence のユーザーを名前・IDで検索" value="${esc(userSearch.q)}" aria-describedby="cfr-user-help">
            <div class="user-results" role="listbox" aria-label="検索結果">${userResultsHtml()}</div>
          </div>
          <span class="help" id="cfr-user-help">上の候補は、これまでにグループへ追加したことがある人です。新しい人は検索して追加してください。見つからないときは ID を入力して Enter で追加します</span>
        </div>

        ${d.editors.length ? `
        <div class="field">
          <span class="lab">編集者の判定</span>
          <div class="radio-row">
            <label><input type="radio" name="cfr-match" data-act="match" value="period" ${d.editorMode !== "last" ? "checked" : ""}>期間内に更新したページ</label>
            <label><input type="radio" name="cfr-match" data-act="match" value="last" ${d.editorMode === "last" ? "checked" : ""}>最後に更新したページだけ</label>
          </div>
          <span class="help">「期間内に更新したページ」は、そのあとで別の人が更新したページも出します(カードに指定した人の更新も出ます)。期間より前に編集しただけのページは出しません。</span>
        </div>` : ""}

        <div class="field">
          <span class="lab">ラベル</span>
          <div class="chips" role="group" aria-label="ラベル">
            <button type="button" class="opt" data-act="label-all" aria-pressed="${!d.labels.length}">指定しない</button>
            ${uniq((store.labels || []).concat(d.labels)).map(l => `<button type="button" class="opt" data-act="label" data-v="${esc(l)}" aria-pressed="${d.labels.includes(l)}">#${esc(l)}</button>`).join("")}
          </div>
          <div class="add-row">
            <input id="cfr-label-in" class="text" placeholder="ラベル名を追加。カンマ区切り可(例: ui, spec)">
            <button type="button" data-act="label-add">追加</button>
          </div>
          ${d.labels.length > 1 ? `
          <div class="radio-row">
            <label><input type="radio" name="cfr-lmatch" data-act="lmatch" value="any" ${d.labelMatch !== "all" ? "checked" : ""}>どれか1つが付いている</label>
            <label><input type="radio" name="cfr-lmatch" data-act="lmatch" value="all" ${d.labelMatch === "all" ? "checked" : ""}>すべて付いている</label>
          </div>` : ""}
          <span class="help">候補は直近${opts.days}日に更新されたページに付いているラベルです。スペース・編集者の条件と組み合わせて絞り込みます</span>
        </div>

        <div class="preview" aria-live="polite">${pv}</div>

        <div class="actions">
          <button type="button" class="primary" data-act="save" ${dirty ? "" : "disabled"}>${isNew ? "タイムラインを追加" : "変更を保存"}</button>
          ${dirty && !isNew ? `<button type="button" class="ghost" data-act="revert">元に戻す</button>` : ""}
          ${dirty ? `<span class="dirty">未保存の変更があります</span>` : justSaved ? `<span class="saved">保存しました</span>` : ""}
          <span class="spacer"></span>
          ${isNew ? `<button type="button" class="ghost" data-act="cancel-new">やめる</button>` : `<button type="button" class="danger" data-act="ask-delete">削除</button>`}
        </div>
        ${confirmDelete ? `<div class="confirm">「${esc(d.name || autoName(d))}」を削除します。既読の記録は残ります。<button type="button" class="danger" data-act="delete">削除する</button><button type="button" data-act="cancel-delete">キャンセル</button></div>` : ""}
      `;
    }

    let catConfirm = null; // 削除確認中のカテゴリID

    function renderCats() {
      const cats = store.state.categories;
      const countOf = id => store.state.timelines.filter(t => t.categoryId === id).length;
      const rowsHtml = cats.map((c, i) => `
        <div class="cat-row">
          <input id="cfr-catname-${esc(c.id)}" class="text" data-cat-name="${esc(c.id)}" value="${esc(c.name)}" aria-label="カテゴリ名">
          <span class="cat-n num" title="タイムライン数">${countOf(c.id)} 列</span>
          <span class="ord">
            <button type="button" class="icon-btn" data-act="cat-up" data-id="${esc(c.id)}" ${i === 0 ? "disabled" : ""} aria-label="上の行へ">↑</button>
            <button type="button" class="icon-btn" data-act="cat-down" data-id="${esc(c.id)}" ${i === cats.length - 1 ? "disabled" : ""} aria-label="下の行へ">↓</button>
          </span>
          <button type="button" class="danger" data-act="cat-ask-delete" data-id="${esc(c.id)}">削除</button>
        </div>
        ${catConfirm === c.id ? `<div class="confirm">「${esc(c.name)}」を削除します。所属する ${countOf(c.id)} 列は未分類に移ります。<button type="button" class="danger" data-act="cat-delete" data-id="${esc(c.id)}">削除する</button><button type="button" data-act="cat-cancel">キャンセル</button></div>` : ""}
      `).join("");

      return `
        <div class="field">
          <span class="lab">大カテゴリ</span>
          <span class="help">カテゴリはタイムラインマクロの「行」になります。上から順に表示され、未分類のタイムラインは最後の行にまとまります。名前は入力欄から離れると保存されます。</span>
        </div>
        <div class="cat-list">${rowsHtml || `<div class="cat-empty">まだカテゴリがありません。下から追加してください。</div>`}</div>
        <div class="field">
          <label for="cfr-cat-new">カテゴリを追加</label>
          <div class="add-row">
            <input id="cfr-cat-new" class="text" placeholder="例: UI仕様 / アート / 企画">
            <button type="button" class="primary" data-act="cat-add">追加</button>
          </div>
        </div>
        <div class="actions"><span class="spacer"></span><button type="button" class="ghost" data-act="cats-done">タイムラインの編集に戻る</button></div>
      `;
    }

    // ---- ユーザー検索 ----
    let userSearch = { q: "", loading: false, results: [], error: null, seq: 0 };
    let userTimer = null;

    function userResultsHtml() {
      const u = userSearch;
      if (!u.q.trim()) return "";
      if (u.loading) return `<div class="ur-msg">検索中…</div>`;
      if (u.error) return `<div class="ur-msg err">${esc(u.error)}</div>`;
      if (!u.results.length) return `<div class="ur-msg">見つかりませんでした。Enter で「${esc(u.q.trim())}」を ID として追加します</div>`;
      return u.results.map(r => {
        const on = draft && draft.editors.includes(r.username);
        return `<button type="button" class="ur-item" role="option" aria-selected="${on}" data-act="user-pick" data-v="${esc(r.username)}" data-name="${esc(r.displayName)}">
          <span class="ur-name">${esc(r.displayName)}</span><span class="ur-id">${esc(r.username)}</span>${on ? `<span class="ur-on">追加済み</span>` : ""}
        </button>`;
      }).join("");
    }

    // ---- スペース検索(読み込んだスペース一覧から名前・キーで絞る) ----
    let spaceQ = "";
    function spaceHits(q) {
      const t = q.trim().toLowerCase();
      if (!t) return [];
      return (store.spaces || []).filter(x => x.key.toLowerCase().includes(t) || (x.name || "").toLowerCase().includes(t))
        .sort((a, b) => (a.key.toLowerCase() === t ? -1 : 0) - (b.key.toLowerCase() === t ? -1 : 0) || (a.key.toLowerCase().startsWith(t) ? -1 : 0) - (b.key.toLowerCase().startsWith(t) ? -1 : 0))
        .slice(0, 20);
    }
    function spaceResultsHtml() {
      if (!spaceQ.trim()) return "";
      const hits = spaceHits(spaceQ);
      if (!hits.length) return `<div class="ur-msg">${(store.spaces || []).length ? "見つかりませんでした" : "スペースの一覧を読み込めていません"}。Enter で「${esc(spaceQ.trim().toUpperCase())}」をスペースキーとして追加します</div>`;
      return hits.map(x => {
        const on = draft && draft.spaces.includes(x.key);
        return `<button type="button" class="ur-item" role="option" aria-selected="${on}" data-act="space-pick" data-v="${esc(x.key)}"><span class="ur-name">${esc(x.name || x.key)}</span><span class="ur-id">${esc(x.key)}</span>${on ? `<span class="ur-on">追加済み</span>` : ""}</button>`;
      }).join("");
    }
    function refreshSpaceResults() {
      const box = wrap.querySelector(".space-results");
      if (box) box.innerHTML = spaceResultsHtml();
    }

    function refreshUserResults() {
      const box = wrap.querySelector(".user-results");
      if (box) box.innerHTML = userResultsHtml();
    }

    // ---- 重要な更新者の検索 ----
    let impSearch = { q: "", loading: false, results: [], error: null, seq: 0 }, impTimer = null;
    function impResultsHtml() {
      const u = impSearch;
      if (!u.q.trim()) return "";
      if (u.loading) return `<div class="ur-msg">検索中…</div>`;
      if (u.error) return `<div class="ur-msg err">${esc(u.error)}</div>`;
      if (!u.results.length) return `<div class="ur-msg">見つかりませんでした。Enter で「${esc(u.q.trim())}」を ID として追加します</div>`;
      const cur = new Set((store.state.important || []).map(e => e.username));
      return u.results.map(r => `<button type="button" class="ur-item" role="option" aria-selected="${cur.has(r.username)}" data-act="imp-pick" data-v="${esc(r.username)}" data-name="${esc(r.displayName)}"><span class="ur-name">${esc(r.displayName)}</span><span class="ur-id">${esc(r.username)}</span>${cur.has(r.username) ? `<span class="ur-on">追加済み</span>` : ""}</button>`).join("");
    }
    function refreshImpResults() { const box = wrap.querySelector(".imp-results"); if (box) box.innerHTML = impResultsHtml(); }
    function runImpSearch(q) {
      clearTimeout(impTimer);
      impSearch.q = q;
      if (!q.trim()) { impSearch.loading = false; impSearch.results = []; impSearch.error = null; refreshImpResults(); return; }
      impSearch.loading = true; impSearch.error = null; refreshImpResults();
      const seq = ++impSearch.seq;
      impTimer = setTimeout(async () => {
        try {
          const list = await store.searchUsers(q.trim());
          if (seq !== impSearch.seq) return;
          impSearch.results = list; impSearch.loading = false;
        } catch (e) {
          if (seq !== impSearch.seq) return;
          impSearch.loading = false; impSearch.error = `検索できませんでした: ${e.message}`;
        }
        refreshImpResults();
      }, 300);
    }
    function addImportant(username, displayName) {
      if (!username) return;
      const cur = store.state.important || [];
      if (cur.some(e => e.username === username)) { toast("追加済みです"); return; }
      store.setImportant(cur.concat({ username, displayName: displayName && displayName !== username ? displayName : "" }));
      store.rememberEditors([{ username, displayName: displayName || "" }]);
      impSearch = { q: "", loading: false, results: [], error: null, seq: impSearch.seq + 1 };
      toast(`「${displayName || username}」を重要な更新者にしました`);
      setTimeout(() => { const n = wrap.querySelector("#cfr-imp-q"); if (n) n.focus({ preventScroll: true }); }, 0);
    }

    function runUserSearch(q) {
      clearTimeout(userTimer);
      userSearch.q = q;
      if (!q.trim()) { userSearch.loading = false; userSearch.results = []; userSearch.error = null; refreshUserResults(); return; }
      userSearch.loading = true; userSearch.error = null; refreshUserResults();
      const seq = ++userSearch.seq;
      userTimer = setTimeout(async () => {
        try {
          const list = await store.searchUsers(q.trim());
          if (seq !== userSearch.seq) return;
          userSearch.results = list; userSearch.loading = false;
        } catch (e) {
          if (seq !== userSearch.seq) return;
          userSearch.loading = false; userSearch.error = `検索できませんでした: ${e.message}`;
        }
        refreshUserResults();
      }, 300);
    }

    function addEditor(username, displayName) {
      if (!draft || !username) return;
      if (!draft.editors.includes(username)) draft.editors = draft.editors.concat(username);
      if (displayName && displayName !== username) draft.editorNames = Object.assign({}, draft.editorNames, { [username]: displayName });
      touch();
    }

    function colorField(key, label, help) {
      const cur = store.state.display[key];
      const val = cur || DEFAULT_COLORS[key];
      return `
        <div class="field">
          <span class="lab">${label}</span>
          <div class="color-row">
            <input id="cfr-${key}" type="color" class="color-in" data-color-key="${key}" value="${val}" aria-label="${label}">
            <div class="swatches" role="group" aria-label="${label}の候補">
              ${COLOR_PRESETS.map(c => `<button type="button" class="sw" data-act="state-color" data-key="${key}" data-v="${c}" aria-pressed="${val === c}" title="${c}" aria-label="${c}" style="--c:${c}"></button>`).join("")}
            </div>
            ${cur ? `<button type="button" class="ghost" data-act="state-color-reset" data-key="${key}">既定に戻す</button>` : `<span class="name-src">既定の色</span>`}
          </div>
          <span class="help">${help}に使います</span>
        </div>`;
    }

    function renderDisplay() {
      const syncPageId = opts.syncPage || opts.settingsPage;
      const fmtAt = t => { if (!t) return "まだ"; const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
      const cur = store.state.display.height;
      const curW = store.state.display.width;
      const links = store.state.links || [];
      const linkRows = links.map((l, i) => `
          <div class="link-row">
            <input class="text l-text" data-link-text="${esc(l.id)}" value="${esc(l.text)}" placeholder="表示名" aria-label="リンクの表示名">
            <input class="text l-url" data-link-url="${esc(l.id)}" value="${esc(l.url)}" placeholder="https://… または /display/…" aria-label="リンクの URL">
            <span class="ord">
              <button type="button" class="icon-btn" data-act="link-up" data-id="${esc(l.id)}" ${i === 0 ? "disabled" : ""} aria-label="前へ">↑</button>
              <button type="button" class="icon-btn" data-act="link-down" data-id="${esc(l.id)}" ${i === links.length - 1 ? "disabled" : ""} aria-label="後ろへ">↓</button>
            </span>
            <button type="button" class="danger" data-act="link-delete" data-id="${esc(l.id)}">削除</button>
          </div>`).join("");
      const imp = store.state.important || [];
      return `
        <div class="field">
          <span class="lab">重要な更新者</span>
          <div class="chips" role="group" aria-label="重要な更新者">
            ${imp.map(e => `<span class="opt on imp-chip">${esc(e.displayName || store.nameOf(e.username))}<span class="sub">${esc(e.username)}</span><button type="button" class="imp-x" data-act="imp-remove" data-v="${esc(e.username)}" aria-label="${esc(e.displayName || e.username)}を外す" title="外す">×</button></span>`).join("") || `<span class="cat-empty">まだいません。下から検索して追加してください。</span>`}
          </div>
          <div class="user-search">
            <input id="cfr-imp-q" class="text" type="search" autocomplete="off" placeholder="Confluence のユーザーを名前・IDで検索" value="${esc(impSearch.q)}">
            <div class="user-results imp-results" role="listbox" aria-label="検索結果">${impResultsHtml()}</div>
          </div>
          <span class="help">この人が更新したページ(グループで指定した人の更新として出ているものも含みます)のカードに「優先度：高」を付けます。ほかの PC にも同期されます。</span>
        </div>
        <div class="field">
          <span class="lab">リンク</span>
          <div class="link-list">${linkRows || `<div class="cat-empty">まだリンクがありません。下から追加してください。</div>`}</div>
          <div class="link-row">
            <input id="cfr-link-text" class="text l-text" placeholder="表示名(例: ホーム)" aria-label="追加するリンクの表示名">
            <input id="cfr-link-url" class="text l-url" placeholder="URL(https://… または /display/…)" aria-label="追加するリンクの URL">
            <button type="button" class="primary" data-act="link-add" ${links.length >= LINKS_MAX ? "disabled" : ""}>追加</button>
          </div>
          <span class="help">タイムラインの検索バーの下に並べるリンクです(新しいタブで開きます)。表示名が空なら URL を出します。URL は http(s):// で始まるものか、/ で始まる Confluence 内のパスを使えます。変更は入力欄から離れると保存され、ほかの PC にも同期されます。</span>
        </div>
        <div class="field">
          <span class="lab">グループの高さ</span>
          <div class="chips" role="group" aria-label="グループの高さ">
            ${HEIGHTS.map(h => `<button type="button" class="opt" data-act="h-set" data-v="${h || ""}" aria-pressed="${cur === h}">${heightLabel(h)}</button>`).join("")}
          </div>
          <div class="add-row">
            <input id="cfr-h-custom" class="text" type="number" min="${MIN_H}" max="${MAX_H}" step="20" placeholder="任意の高さ(px)" value="${cur && !HEIGHTS.includes(cur) ? cur : ""}">
            <button type="button" data-act="h-custom">適用</button>
          </div>
          <span class="help">すべてのグループ(タイムラインの列)に一律で適用します。「画面に合わせる」は、上部のバーとタブの下から画面の下端までの高さです(タイムラインマクロに data-height を書いたときは、その高さが既定になります)。列の上にカーソルがある間は列の中だけがスクロールし、端に着いてもページはスクロールしません。</span>
        </div>
        <div class="field">
          <span class="lab">グループの横幅</span>
          <div class="chips" role="group" aria-label="グループの横幅">
            ${WIDTHS.map(w => `<button type="button" class="opt" data-act="w-set" data-v="${w || ""}" aria-pressed="${curW === w}">${widthLabel(w)}</button>`).join("")}
          </div>
          <div class="add-row">
            <input id="cfr-w-custom" class="text" type="number" min="${MIN_W}" max="${MAX_W}" step="20" placeholder="任意の横幅(px)" value="${curW && !WIDTHS.includes(curW) ? curW : ""}">
            <button type="button" data-act="w-custom">適用</button>
          </div>
          <span class="help">すべてのグループに一律で適用します。列が画面に収まらない分は、カテゴリの行の中で横にスクロールします。</span>
        </div>
        <div class="field">
          <span class="lab">テーマ</span>
          <div class="chips" role="group" aria-label="テーマ">
            ${[[null, `既定(${THEME_LABEL[opts.theme] || "ライト"})`], ["light", "ライト"], ["dark", "ダーク"], ["auto", "システムに合わせる"]].map(([v, l]) => `<button type="button" class="opt" data-act="theme-set" data-v="${v || ""}" aria-pressed="${(store.state.display.theme || null) === v}">${l}</button>`).join("")}
          </div>
          <span class="help">タイムラインと設定画面の両方に使います。「システムに合わせる」は Confluence のカラーモード(なければ OS の設定)に合わせて切り替わります。「既定」はマクロの data-cfr-theme の指定です。</span>
        </div>
        <div class="field">
          <span class="lab">更新のカードの変更点</span>
          <div class="chips" role="group" aria-label="更新のカードの変更点">
            ${[[null, "出す(既定)"], [false, "出さない"]].map(([v, l]) => `<button type="button" class="opt" data-act="cd-set" data-v="${v === false ? "off" : ""}" aria-pressed="${(store.state.display.cardDiff === false ? false : null) === v}">${l}</button>`).join("")}
          </div>
          <span class="help">前に読んだあとで更新されたページのカードに、最初の変更を1件出します(「ほか n 件」で全部)。画面に見えているカードだけ、1ページにつき Confluence へ2〜3回通信します。</span>
        </div>
        <div class="field">
          <span class="lab">ページの開き方</span>
          <div class="chips" role="group" aria-label="ページの開き方">
            ${[[null, "小窓(既定)"], ["tab", "新しいタブ"]].map(([v, l]) => `<button type="button" class="opt" data-act="open-set" data-v="${v || ""}" aria-pressed="${(store.state.display.openIn || null) === v}">${l}</button>`).join("")}
          </div>
          <span class="help">小窓は画面の上に浮かび、ドラッグで移動・右下で大きさを変えられます。Chrome / Edge では別ウィンドウにして、ほかのアプリより前に出せます。小窓でも Ctrl / ⌘ を押しながらクリックすると新しいタブで開きます。</span>
        </div>
        <div class="field">
          <span class="lab">全件の取り直し</span>
          <div class="add-row"><button type="button" data-act="full-refetch">すべてのグループを全件で取り直す</button></div>
          <span class="help">更新ボタンは新しい更新だけを取ります(差分取得)。ラベルが外れた・移動した・削除されたページは、6時間ごとの全件の取り直しで一覧から消えます。すぐ反映したいときに押してください。開いているタイムラインにもすぐ反映されます。</span>
        </div>
        <div class="field">
          <span class="lab">1回の取得件数</span>
          <div class="chips" role="group" aria-label="1回の取得件数">
            ${LIMITS.map(v => `<button type="button" class="opt" data-act="l-set" data-v="${v || ""}" aria-pressed="${store.state.display.limit === v}">${countLabel(v, opts.limit)}</button>`).join("")}
          </div>
          <div class="add-row">
            <input id="cfr-l-custom" class="text" type="number" min="${MIN_L}" max="${MAX_L}" step="10" placeholder="任意の件数(${MIN_L}〜${MAX_L})" value="${store.state.display.limit && !LIMITS.includes(store.state.display.limit) ? store.state.display.limit : ""}">
            <button type="button" data-act="l-custom">適用</button>
          </div>
          <span class="help">Confluence に1回で問い合わせる件数です。期間内は最後までページ送りで取得するので、件数を変えても取りこぼしはありません。大きくすると取得の回数が減り、1回の応答は重くなります。</span>
        </div>
        <div class="field">
          <span class="lab">1グループの上限</span>
          <div class="chips" role="group" aria-label="1グループの上限">
            ${MAXES.map(v => `<button type="button" class="opt" data-act="m-set" data-v="${v || ""}" aria-pressed="${store.state.display.max === v}">${countLabel(v, opts.max)}</button>`).join("")}
          </div>
          <div class="add-row">
            <input id="cfr-m-custom" class="text" type="number" min="${MIN_M}" max="${MAX_M}" step="50" placeholder="任意の件数(${MIN_M}〜${MAX_M})" value="${store.state.display.max && !MAXES.includes(store.state.display.max) ? store.state.display.max : ""}">
            <button type="button" data-act="m-custom">適用</button>
          </div>
          <span class="help">1グループで持つ最大の件数です(ページとコメントはそれぞれ数えます)。上限に達した列の下端には「上限に達しました」と出ます。件数と上限を変えると、すべてのグループを取り直します。</span>
        </div>
        ${colorField("unreadColor", "未読の色", "まだ開いていないページの印とカードの背景")}
        ${colorField("updatedColor", "更新の色", "読んだ後に更新されたページの印・版の表示・カードの背景")}
        <div class="field">
          <span class="lab">見え方</span>
          <div class="color-preview">
            <div class="cp-card unread"><span class="cp-dot"></span><b>未読のページ</b><span class="cp-meta">藤田 ・ 2時間前 ・ v3</span></div>
            <div class="cp-card updated"><span class="cp-dot"></span><b>更新されたページ</b><span class="cp-meta">佐藤 ・ 5時間前 ・ <em>v7→v8</em></span></div>
            <div class="cp-card read"><span class="cp-dot"></span><b>既読のページ</b><span class="cp-meta">中村 ・ 1日前 ・ v2</span></div>
          </div>
        </div>
        <div class="field">
          <span class="lab">保存先</span>
          <div class="sync-status">このブラウザ(IndexedDB)に保存しています ・ 使用量 <b class="num">${(store.storage.bytes / 1024).toFixed(1)}</b> KB ・ 既読の記録 <b class="num">${store.storage.count.toLocaleString()}</b> 件</div>
          ${syncPageId ? `<div class="sync-status">同期ページ(ID ${esc(syncPageId)})の content property で PC の間を合わせています。<br>
            ${store.syncing ? `<b>${esc(store.sync.job || "同期")}中…</b> ・ ` : ""}未送信 <b class="num">${store.sync.pending}</b> 個 ・ 最後に成功 <b>${fmtAt(store.sync.lastOkAt)}</b> ・ 最後に確認 <b>${fmtAt(store.sync.lastCheckAt)}</b><br>
            同期ページの応答 ${["check", "get", "put", "list"].filter(k => store.sync.times[k] != null).map(k => `${{ check: "確認", get: "読み込み", put: "書き込み", list: "すべて読み込み" }[k]} <b class="num">${(store.sync.times[k] / 1000).toFixed(1)}</b>秒`).join(" ・ ") || "まだ測っていません"}
            ${Math.max(0, ...Object.values(store.sync.times)) > 5000 ? `<br><span class="save-err">同期ページの応答が遅くなっています。新しい同期ページを作ってマクロの data-sync-page を変えると、速くなる見込みです(README の「同期ページが重くなったら」)。</span>` : ""}<br>
            この PC <b>${esc(store.storage.pc || "")}</b> ・ 最後に書いた PC <b>${store.storage.lastWriter ? esc(store.storage.lastWriter.pc) + (store.storage.lastWriter.pc === store.storage.pc ? "(この PC)" : "") + " " + fmtAt(store.storage.lastWriter.at) : "まだ"}</b><br>
            前回の同期 <b>${fmtAt(store.storage.lastSyncAt)}</b> ・ 合計 <b class="num">${(store.storage.props.reduce((a, p) => a + p.bytes, 0) / 1024).toFixed(1)}</b> KB ・ 一番大きい property <b class="num">${(Math.max(0, ...store.storage.props.map(p => p.bytes)) / 1024).toFixed(1)}</b> KB / 32 KB
            ${store.syncError ? `<br><span class="save-err">${esc(store.syncError)}</span>` : ""}</div>
          <div class="add-row"><button type="button" data-act="sync-now"${store.syncing ? " disabled" : ""}>今すぐ同期する</button>${opts.settingsPage && opts.syncPage && opts.settingsPage !== opts.syncPage ? `<button type="button" data-act="clean-old">設定ページの古い property を消す</button>` : ""}</div>` : `<div class="sync-status">マクロに data-sync-page(同期ページのID)を付けると、PC の間で既読と設定を合わせられます</div>`}
          <span class="help">既読を付けると、数秒ためてから、最近の既読の操作を cfr-last にまとめて同期ページへ書きます(ふつうは通信1回。書けなかった分はこのブラウザに残し、次の機会に書きます)。開いたとき・5分以上たって画面に戻ったときは cfr-last だけを読んで、ほかの PC の既読を取り込みます。同期ページとの通信は裏で1つずつ行い、表示や操作は待ちません。このブラウザと同期ページは同じルールで既読を残します(表示期間(${opts.days}日)を${PROP.keepDays}日以上過ぎて表示されていないページの既読と、${PROP.tombDays}日以上前の「未読に戻した」記録は消し、1つ 32KB の property 16 個に入る分まで)。</span>
        </div>
        <div class="field">
          <span class="lab">書き出し・読み込み</span>
          <div class="add-row">
            <button type="button" data-act="export-file">ファイルに書き出す</button>
            <button type="button" data-act="export-copy">コピー</button>
            <label class="file-btn"><input type="file" id="cfr-import-file" accept=".json,application/json" hidden><span>ファイルから読み込む</span></label>
          </div>
          <div class="add-row">
            <textarea id="cfr-import-text" class="text" rows="2" placeholder="書き出した内容を貼り付けて「読み込む」"></textarea>
            <button type="button" data-act="import-text">読み込む</button>
          </div>
          <span class="help">別の PC やブラウザで使うときや控えを残したいときは、ここで書き出して読み込んでください。読み込むとグループの設定は置き換わり、既読は両方を合わせます。</span>
        </div>
        <div class="actions"><span class="spacer"></span><button type="button" class="ghost" data-act="cats-done">タイムラインの編集に戻る</button></div>`;
    }

    function touch() { dirty = true; justSaved = false; schedulePreview(); render(); }
    function toggleIn(arr, v) { return arr.includes(v) ? arr.filter(x => x !== v) : arr.concat(v); }

    wrap.addEventListener("click", e => {
      const btn = e.target.closest("[data-act]");
      if (!btn || btn.disabled) return;
      const act = btn.dataset.act;
      const tls = store.state.timelines;

      if (act === "up" || act === "down") {
        // 同じカテゴリ(行)の中で入れ替える
        e.stopPropagation();
        const me = tls.find(t => t.id === btn.dataset.id);
        if (!me) return;
        const sib = tls.filter(t => (t.categoryId || null) === (me.categoryId || null));
        const k = sib.indexOf(me);
        const other = sib[act === "up" ? k - 1 : k + 1];
        if (!other) return;
        const list = tls.slice();
        const a = list.indexOf(me), b = list.indexOf(other);
        list[a] = other; list[b] = me;
        store.setTimelines(list);
        return;
      }
      if (act === "cats") {
        if (dirty && selectedId !== "__cats__") toast("未保存の変更を破棄しました");
        selectedId = "__cats__"; draft = null; dirty = false; catConfirm = null; render();
        return;
      }
      if (act === "cats-done") { selectedId = null; draft = null; render(); return; }
      if (act === "display") {
        if (dirty && selectedId !== "__display__") toast("未保存の変更を破棄しました");
        selectedId = "__display__"; draft = null; dirty = false; render();
        return;
      }
      if (act === "state-color" || act === "state-color-reset") {
        const key = btn.dataset.key;
        const v = act === "state-color" ? validHex(btn.dataset.v) : null;
        store.setDisplay({ [key]: v && v !== DEFAULT_COLORS[key] ? v : null });
        return;
      }
      if (act === "w-set" || act === "w-custom") {
        let v = act === "w-set" ? parseInt(btn.dataset.v, 10) : parseInt(wrap.querySelector("#cfr-w-custom").value, 10);
        if (act === "w-custom" && !v) { toast(`${MIN_W}〜${MAX_W} の数値を入力してください`); return; }
        v = v ? clampW(v) : null;
        store.setDisplay({ width: v });
        toast(`グループの横幅を「${widthLabel(v)}」にしました`);
        return;
      }
      if (act === "export-file") {
        try {
          const blob = new Blob([store.exportState()], { type: "application/json" });
          const a = document.createElement("a");
          const d = new Date();
          a.href = URL.createObjectURL(blob);
          a.download = `feed-reader-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}.json`;
          root.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 2000);
          toast("書き出しました");
        } catch (e) { toast("書き出せませんでした。「コピー」を使ってください"); }
        return;
      }
      if (act === "export-copy") {
        const text = store.exportState();
        const ok = () => toast("コピーしました。移したい PC の設定画面で貼り付けてください");
        const fallback = () => { const ta = wrap.querySelector("#cfr-import-text"); ta.value = text; ta.select(); toast("下の欄に書き出しました。選択してコピーしてください"); };
        try { navigator.clipboard.writeText(text).then(ok, fallback); } catch (e) { fallback(); }
        return;
      }
      if (act === "import-text") {
        const ta = wrap.querySelector("#cfr-import-text");
        if (!ta.value.trim()) { toast("書き出した内容を貼り付けてください"); return; }
        try { const r = store.importState(ta.value); ta.value = ""; selectedId = null; draft = null; dirty = false; render(); toast(`読み込みました(グループ ${r.timelines} 件・既読 ${r.read} 件)`); }
        catch (e) { toast(e.message); }
        return;
      }
      if (act === "sync-now") { store.syncNow().then(() => toast(store.syncError ? "同期できませんでした" : "同期しました")); render(); return; }
      if (act === "clean-old") {
        btn.disabled = true;
        store.cleanOldProps().then(n => toast(n ? `設定ページの古い property を ${n} 個消しました` : "消す property はありませんでした"), e => { toast("消せませんでした: " + (e.message || e)); btn.disabled = false; });
        return;
      }
      if (act === "full-refetch") {
        store.requestFull();
        toast("全件の取り直しを始めました。タイムラインを開いていないときは、次に開いたときに取り直します");
        return;
      }
      if (act === "cd-set") {
        const off = btn.dataset.v === "off";
        store.setDisplay({ cardDiff: off ? false : null });
        toast(off ? "更新のカードに変更点を出さないようにしました" : "更新のカードに変更点を出すようにしました");
        return;
      }
      if (act === "open-set") {
        const v = btn.dataset.v || null;
        store.setDisplay({ openIn: v });
        toast(v === "tab" ? "ページを新しいタブで開くようにしました" : "ページを小窓で開くようにしました");
        return;
      }
      if (act === "theme-set") {
        const v = btn.dataset.v || null;
        store.setDisplay({ theme: v });
        toast(`テーマを「${v ? THEME_LABEL[v] : "既定"}」にしました`);
        return;
      }
      if (act === "l-set" || act === "l-custom" || act === "m-set" || act === "m-custom") {
        const isL = act[0] === "l";
        const custom = act.endsWith("custom");
        let v = custom ? parseInt(wrap.querySelector(isL ? "#cfr-l-custom" : "#cfr-m-custom").value, 10) : parseInt(btn.dataset.v, 10);
        if (custom && !v) { toast(isL ? `${MIN_L}〜${MAX_L} の数値を入力してください` : `${MIN_M}〜${MAX_M} の数値を入力してください`); return; }
        v = v ? (isL ? clampL(v) : clampM(v)) : null;
        store.setDisplay(isL ? { limit: v } : { max: v });
        toast(`${isL ? "1回の取得件数" : "1グループの上限"}を「${countLabel(v, isL ? opts.limit : opts.max)}」にしました。すべてのグループを取り直します`);
        return;
      }
      if (act === "h-set" || act === "h-custom") {
        let v = act === "h-set" ? parseInt(btn.dataset.v, 10) : parseInt(wrap.querySelector("#cfr-h-custom").value, 10);
        if (act === "h-custom" && !v) { toast(`${MIN_H}〜${MAX_H} の数値を入力してください`); return; }
        v = v ? clampH(v) : null;
        store.setDisplay({ height: v });
        toast(`グループの高さを「${heightLabel(v)}」にしました`);
        return;
      }
      if (act === "imp-pick") { addImportant(btn.dataset.v, btn.dataset.name); return; }
      if (act === "imp-remove") {
        const cur = store.state.important || [], gone = cur.find(e => e.username === btn.dataset.v);
        store.setImportant(cur.filter(e => e.username !== btn.dataset.v));
        if (gone) toast(`「${gone.displayName || gone.username}」を外しました`, () => store.setImportant((store.state.important || []).concat(gone)));
        return;
      }
      if (act.indexOf("link-") === 0) {
        const links = (store.state.links || []).slice();
        const id = btn.dataset.id, i = links.findIndex(l => l.id === id);
        if (act === "link-add") {
          const tIn = wrap.querySelector("#cfr-link-text"), uIn = wrap.querySelector("#cfr-link-url");
          const url = safeUrl(uIn.value);
          if (!url) { toast("URL は http(s):// か / で始めてください"); uIn.focus({ preventScroll: true }); return; }
          const text = tIn.value.trim();
          store.setLinks(links.concat({ id: "l" + Math.random().toString(36).slice(2, 9), text, url }));
          toast(`リンク「${text || url}」を追加しました`);
          setTimeout(() => { const n = wrap.querySelector("#cfr-link-text"); if (n) n.focus({ preventScroll: true }); }, 0);
        } else if (act === "link-up" || act === "link-down") {
          const j = act === "link-up" ? i - 1 : i + 1;
          if (i < 0 || j < 0 || j >= links.length) return;
          const tmp = links[i]; links[i] = links[j]; links[j] = tmp;
          store.setLinks(links);
        } else if (act === "link-delete" && i >= 0) {
          const removed = links[i];
          store.setLinks(links.filter(l => l.id !== id));
          toast(`リンク「${removed.text || removed.url}」を削除しました`, () => {
            const cur = (store.state.links || []).slice(); cur.splice(i, 0, removed); store.setLinks(cur);
          });
        }
        return;
      }
      if (act.indexOf("cat-") === 0) {
        const cats = store.state.categories;
        const id = btn.dataset.id;
        if (act === "cat-add") {
          const inp = wrap.querySelector("#cfr-cat-new");
          const name = inp.value.trim();
          if (!name) { toast("カテゴリ名を入力してください"); return; }
          store.setCategories(cats.concat({ id: "c" + Math.random().toString(36).slice(2, 9), name, collapsed: false }));
          toast(`カテゴリ「${name}」を追加しました`);
          setTimeout(() => { const n = wrap.querySelector("#cfr-cat-new"); if (n) n.focus({ preventScroll: true }); }, 0);
        } else if (act === "cat-up" || act === "cat-down") {
          const i = cats.findIndex(c => c.id === id), j = act === "cat-up" ? i - 1 : i + 1;
          if (i < 0 || j < 0 || j >= cats.length) return;
          const list = cats.slice(); const tmp = list[i]; list[i] = list[j]; list[j] = tmp;
          store.setCategories(list);
        } else if (act === "cat-ask-delete") { catConfirm = id; render(); }
        else if (act === "cat-cancel") { catConfirm = null; render(); }
        else if (act === "cat-delete") {
          const removed = cats.find(c => c.id === id);
          const idx = cats.indexOf(removed);
          const members = store.state.timelines.filter(t => t.categoryId === id).map(t => t.id);
          catConfirm = null;
          store.setCategories(cats.filter(c => c.id !== id));
          toast(`カテゴリ「${removed.name}」を削除しました`, () => {
            const list = store.state.categories.slice(); list.splice(idx, 0, removed);
            store.setCategories(list);
            store.setTimelines(store.state.timelines.map(t => members.includes(t.id) ? Object.assign({}, t, { categoryId: id }) : t));
          });
        }
        return;
      }
      if (act === "select") {
        if (btn.dataset.id === selectedId) return;
        if (dirty) { toast("未保存の変更を破棄しました"); }
        startEdit(tls.find(t => t.id === btn.dataset.id)); render(); return;
      }
      if (act === "new") {
        e.stopPropagation();
        newDraft(btn.dataset.cat || null); render();
        setTimeout(() => { const n = wrap.querySelector("#cfr-name"); if (n) n.focus({ preventScroll: true }); }, 0);
        return;
      }
      if (!draft) return;

      switch (act) {
        case "space-all": draft.spaces = []; touch(); break;
        case "space": draft.spaces = toggleIn(draft.spaces, btn.dataset.v); touch(); break;
        case "space-pick": {
          if (!draft.spaces.includes(btn.dataset.v)) draft.spaces = draft.spaces.concat(btn.dataset.v);
          spaceQ = ""; touch();
          setTimeout(() => { const n = wrap.querySelector("#cfr-space-q"); if (n) n.focus({ preventScroll: true }); }, 0);
          break;
        }
        case "editor-all": draft.editors = []; touch(); break;
        case "editor": draft.editors = toggleIn(draft.editors, btn.dataset.v); touch(); break;
        case "user-pick": addEditor(btn.dataset.v, btn.dataset.name); break;
        case "color": draft.color = btn.dataset.v || null; touch(); break;
        case "comments": draft.includeComments = !draft.includeComments; touch(); break;
        case "label-all": draft.labels = []; touch(); break;
        case "label": draft.labels = toggleIn(draft.labels, btn.dataset.v); touch(); break;
        case "label-add": {
          const inp = wrap.querySelector("#cfr-label-in");
          // Confluence のラベルは小文字で保存されるので合わせる。先頭の # は外す
          const vals = splitList(inp.value).map(v => v.replace(/^#/, "").toLowerCase()).filter(Boolean);
          if (!vals.length) { toast("ラベル名を入力してください"); return; }
          draft.labels = uniq(draft.labels.concat(vals)); touch(); break;
        }
        case "save": {
          const tl = Object.assign({}, draft, { name: draft.name.trim() || autoName(draft) });
          const isNew = selectedId === "__new__";
          const list = isNew ? tls.concat(tl) : tls.map(t => t.id === tl.id ? tl : t);
          store.rememberEditors(tl.editors.map(u => ({ username: u, displayName: (tl.editorNames && tl.editorNames[u]) || store.nameOf(u) })));
          store.rememberSpaces(tl.spaces || []);
          store.setTimelines(list, [tl.id]);
          selectedId = tl.id; draft = JSON.parse(JSON.stringify(tl)); dirty = false; justSaved = true;
          toast(isNew ? `「${tl.name}」を追加しました` : `「${tl.name}」を保存しました`);
          render(); break;
        }
        case "revert": startEdit(tls.find(t => t.id === selectedId)); render(); break;
        case "cancel-new": draft = null; selectedId = null; render(); break;
        case "ask-delete": confirmDelete = true; render(); break;
        case "cancel-delete": confirmDelete = false; render(); break;
        case "delete": {
          const removed = tls.find(t => t.id === selectedId);
          const idx = tls.indexOf(removed);
          store.setTimelines(tls.filter(t => t.id !== selectedId));
          draft = null; selectedId = null;
          toast(`「${removed.name}」を削除しました`, () => {
            const list = store.state.timelines.slice(); list.splice(idx, 0, removed);
            store.setTimelines(list, [removed.id]);
          });
          render(); break;
        }
      }
    });

    wrap.addEventListener("keydown", e => {
      if (e.target.matches(".tl-item") && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); e.target.click(); }
      if (e.target.id === "cfr-space-q" && draft) {
        if (e.key === "Enter") {
          e.preventDefault();
          if (e.isComposing) return;
          const hits = spaceHits(spaceQ), t = spaceQ.trim();
          if (!t) return;
          // 一致が1件だけ、またはキーが完全に一致すればそれを、なければ入力をスペースキーとして足す
          const exact = hits.find(x => x.key.toLowerCase() === t.toLowerCase());
          const keys = exact ? [exact.key] : hits.length === 1 ? [hits[0].key] : splitList(t).map(v => v.toUpperCase());
          draft.spaces = uniq(draft.spaces.concat(keys)); spaceQ = ""; touch();
          setTimeout(() => { const n = wrap.querySelector("#cfr-space-q"); if (n) n.focus({ preventScroll: true }); }, 0);
        } else if (e.key === "ArrowDown") { const f = wrap.querySelector(".space-results .ur-item"); if (f) { e.preventDefault(); f.focus({ preventScroll: true }); } }
        else if (e.key === "Escape") { spaceQ = ""; e.target.value = ""; refreshSpaceResults(); }
      }
      if (e.target.id === "cfr-user-q") {
        if (e.key === "Enter") {
          e.preventDefault();
          const first = userSearch.results.find(r => !(draft && draft.editors.includes(r.username)));
          if (first) addEditor(first.username, first.displayName);
          else splitList(e.target.value).forEach(id => addEditor(id)); // 見つからないときは ID として追加
        } else if (e.key === "ArrowDown") {
          const f = wrap.querySelector(".ur-item"); if (f) { e.preventDefault(); f.focus({ preventScroll: true }); }
        } else if (e.key === "Escape") {
          e.target.value = ""; runUserSearch("");
        }
      }
      if (e.target.classList && e.target.classList.contains("ur-item") && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        const sib = e.key === "ArrowDown" ? e.target.nextElementSibling : e.target.previousElementSibling;
        if (sib && sib.classList.contains("ur-item")) sib.focus({ preventScroll: true });
        else if (e.key === "ArrowUp") { const q = wrap.querySelector("#cfr-user-q"); if (q) q.focus({ preventScroll: true }); }
      }
      if (e.key === "Enter" && e.target.id === "cfr-label-in") { e.preventDefault(); wrap.querySelector('[data-act="label-add"]').click(); }
      if (e.key === "Enter" && e.target.id === "cfr-h-custom") { e.preventDefault(); wrap.querySelector('[data-act="h-custom"]').click(); }
      if (e.key === "Enter" && e.target.id === "cfr-l-custom") { e.preventDefault(); wrap.querySelector('[data-act="l-custom"]').click(); }
      if (e.key === "Enter" && e.target.id === "cfr-m-custom") { e.preventDefault(); wrap.querySelector('[data-act="m-custom"]').click(); }
      if (e.key === "Enter" && e.target.id === "cfr-w-custom") { e.preventDefault(); wrap.querySelector('[data-act="w-custom"]').click(); }
      if (e.target.id === "cfr-imp-q") {
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          const t = impSearch.q.trim();
          if (!t) return;
          const r = impSearch.results.length === 1 ? impSearch.results[0] : impSearch.results.find(x => x.username === t);
          if (r) addImportant(r.username, r.displayName); else if (!impSearch.loading && !impSearch.results.length) addImportant(t, "");
        } else if (e.key === "ArrowDown") { const f = wrap.querySelector(".imp-results .ur-item"); if (f) { e.preventDefault(); f.focus({ preventScroll: true }); } }
      }
      if (e.key === "Enter" && (e.target.id === "cfr-link-text" || e.target.id === "cfr-link-url")) { e.preventDefault(); wrap.querySelector('[data-act="link-add"]').click(); }
      if (e.key === "Enter" && (e.target.dataset.linkText || e.target.dataset.linkUrl)) { e.preventDefault(); e.target.blur(); }
      if (e.key === "Enter" && e.target.id === "cfr-cat-new") { e.preventDefault(); wrap.querySelector('[data-act="cat-add"]').click(); }
      if (e.key === "Enter" && e.target.dataset.catName) { e.preventDefault(); e.target.blur(); }

    });

    wrap.addEventListener("input", e => {
      if (e.target.id === "cfr-user-q") { runUserSearch(e.target.value); return; }
      if (e.target.id === "cfr-space-q") { spaceQ = e.target.value; refreshSpaceResults(); return; }
      if (e.target.id === "cfr-imp-q") { runImpSearch(e.target.value); return; }
      if (!draft) return;
      if (e.target.dataset.field === "name") { draft.name = e.target.value; dirty = true; justSaved = false; updateDirtyOnly(); }
    });

    wrap.addEventListener("change", e => {
      if (e.target.id === "cfr-import-file") {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        const rd = new FileReader();
        rd.onload = () => {
          try { const r = store.importState(String(rd.result)); selectedId = null; draft = null; dirty = false; render(); toast(`読み込みました(グループ ${r.timelines} 件・既読 ${r.read} 件)`); }
          catch (err) { toast(err.message); }
        };
        rd.readAsText(f);
        e.target.value = "";
        return;
      }
      if (e.target.dataset.colorKey) {
        const key = e.target.dataset.colorKey, v = validHex(e.target.value);
        if (v) { store.setDisplay({ [key]: v === DEFAULT_COLORS[key] ? null : v }); toast("色を変更しました"); }
        return;
      }
      if (draft && e.target.dataset.act === "match") { draft.editorMode = e.target.value === "last" ? "last" : "period"; touch(); }
      if (draft && e.target.dataset.act === "lmatch") { draft.labelMatch = e.target.value; touch(); }
      if (draft && e.target.dataset.field === "category") { draft.categoryId = e.target.value || null; touch(); }
      if (e.target.dataset.linkText || e.target.dataset.linkUrl) {
        const isUrl = !!e.target.dataset.linkUrl, id = e.target.dataset.linkUrl || e.target.dataset.linkText;
        const links = store.state.links || [], l = links.find(x => x.id === id);
        if (!l) return;
        if (isUrl) {
          const url = safeUrl(e.target.value);
          if (!url) { e.target.value = l.url; toast("URL は http(s):// か / で始めてください"); return; }
          if (url !== l.url) { store.setLinks(links.map(x => x.id === id ? Object.assign({}, x, { url }) : x)); toast("リンクの URL を変更しました"); }
        } else {
          const text = e.target.value.trim();
          if (text !== l.text) { store.setLinks(links.map(x => x.id === id ? Object.assign({}, x, { text }) : x)); toast("リンクの表示名を変更しました"); }
        }
        return;
      }
      if (e.target.dataset.catName) {
        const id = e.target.dataset.catName, name = e.target.value.trim();
        const c = store.state.categories.find(x => x.id === id);
        if (!c) return;
        if (!name) { e.target.value = c.name; toast("カテゴリ名は空にできません"); return; }
        if (name !== c.name) { store.updateCategory(id, { name }); toast(`カテゴリ名を「${name}」にしました`); }
      }
    });

    // 名前入力中は全体を再描画せず、保存ボタンと表示だけ更新する(入力の邪魔をしない)
    function updateDirtyOnly() {
      const b = wrap.querySelector('[data-act="save"]'); if (b) b.disabled = false;
      const acts = wrap.querySelector(".actions");
      if (acts && !acts.querySelector(".dirty")) {
        const s = acts.querySelector(".saved"); if (s) s.remove();
        const span = document.createElement("span"); span.className = "dirty"; span.textContent = "未保存の変更があります";
        acts.insertBefore(span, acts.querySelector(".spacer"));
      }
    }

    store.on(why => {
      // 別マクロでの変更などで選択中のタイムラインが消えたら選び直す
      if (draft && !isPanel(selectedId) && !store.state.timelines.find(t => t.id === selectedId)) { draft = null; selectedId = null; }
      // 別マクロでカテゴリが消えたら、編集中のカテゴリ指定も外す
      if (draft && draft.categoryId && !store.state.categories.find(c => c.id === draft.categoryId)) draft.categoryId = null;
      if (why === "read" && draft) { render(); return; }
      if (why === "pages" || why === "status" || why === "progress") return; // 設定画面には不要
      render();
    });
    render();
    idle(() => store.init({ meta: true, fetch: false }));
  }

  // ==========================================================================
  // scan & boot
  // ==========================================================================
  CFR.scan = function () {
    document.querySelectorAll(".cfr-mount[data-cfr]").forEach(el => {
      if (el.__cfr) return;
      el.__cfr = true;
      const kind = el.getAttribute("data-cfr");
      try {
        if (kind === "board") mountBoard(el);
        else if (kind === "settings") mountSettings(el);
      } catch (e) {
        console.error("[CFR]", e);
        el.textContent = "Feed Reader の起動に失敗しました: " + e.message;
      }
    });
  };
  CFR.stores = stores;

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", CFR.scan);
  else CFR.scan();
  // Confluence はマクロ描画が遅れることがあるので少し後にもう一度探す
  setTimeout(CFR.scan, 800);
})();
