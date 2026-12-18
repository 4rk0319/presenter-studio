# 汎用プレゼン＆発表者UIシステム（`presenter-studio`）仕様書

> **目的**: プレゼン資料＋発表者UIシステムを特定案件の文言・データから完全に切り離して汎用化し、GitHub で管理・再利用できるようにする。非公開スライド本体や台本・録音データは Git 境界と読込機構によって物理的に分離し、ローカル環境で安全にシステムへ乗せて運用する。

---

## 1. リポジトリ構成・公開境界（物理分離）

- `presenter-studio/` を独立した Git リポジトリとして管理し、システム本体と汎用サンプル（`samples/demo/`）のみを追跡する。
- `presenter-studio/.gitignore` により `private/*`（`!private/.gitkeep`）・`*.local.json`・`*.bundle.json`・`exports/` を完全除外する。
- **Why**: 公開リポジトリへ非公開スライド・個人情報・実在URLが混入する事故を物理的に防止するため。

---

## 2. 非公開スライドをシステムへ乗せる運用仕様

1. **URL／ローカルパス読込（`loadFromUrl`）**: `private/<project>/project.json` を `cache: "no-store"` で並列読込し、`<base href>` 注入と `BRIDGE_JS` 自動注入を行う。
2. **ローカルフォルダ／バンドルJSON読込（`loadFromFileList`）**: `webkitdirectory` フォルダ選択・ドラッグ＆ドロップ・単一 `.bundle.json` 読込に対応（合計サイズ上限 **50MB**）。サーバーへ送信せずメモリ内のみで処理する。
3. **初期状態（Default Safe）**: 未指定時は `samples/demo/project.json`（3スライドの汎用テンプレート）のみを読み込む。

---

## 3. `project.json` データ契約（v1.0）

- `schemaVersion`: `"1.0"`
- `projectId` / `storageNamespace`: 英数字・アンダースコア・ハイフン（最大64文字）。`localStorage`（`<ns>_edits`, `<ns>_prefs`, `<ns>_reflect`）および `IndexedDB`（`<ns>_audio`）の保存名前空間を分離。
- `legacyStorageKeys`: 任意の旧キー引き継ぎマップ（`{ edits, prefs, reflect, audio }`）。
- `title` / `obsWindowTitle` / `exportPrefix`: ヘッダー・タイトル・OBS出力ウィンドウ・WAV/ZIP書き出し接頭辞。
- `targetDurationSec`（10〜7200秒）/ `warnBeforeSec`（デフォルト60秒）: タイマー目標と警告閾値。
- `timelineBlocks`: 任意配列。省略時は `slides` の `block` から自動生成。
- `quickNote`: `{ buttonLabel, title, body }` または `null`（`null` 時はボタンをDOMに描画しない）。
- `reflectionCategories`: リフレクション分類タグ配列。
- `decks`: 1〜5件のデッキ定義（`{ id, label, htmlPath?, inlineHtml? }`）。1件時は切替UIを非表示。
- `slides`: `id`, `isMa`, `block`, `partClass?`, `title`, `purpose`, `startSec`, `endSec`, `showQuickNote?`, `beats: [{ label, cue, pause?, text, deckTexts?, tone? }]`。
- `qa`: 任意オブジェクト（`title`, `subtitle`, `searchPlaceholder`, `framework`, `items`）。

---

## 4. セキュリティ・UI品質基準

- ネイティブダイアログ（`alert()` / `confirm()` / `prompt()`）を一切使用しない（2クリック初期化・インラインエラー表示）。
- モーダル（案件読込・OBS設定・書き出し・ショートカット一覧）は `Escape` 閉じ・背景クリック閉じ・背面スクロールロック・フォーカストラップ・トリガー復帰・フォーム `Enter` 送信を備える。
- 公開コード・サンプル内に実案件の固有名詞・個人名・実URL・APIキー・カラー絵文字を含めない。
- CUD（1型3色覚）に基づき、時間超過・尺オーバー等の状態表示は色だけでなくアイコン形状・枠変化・明確な日本語ラベルの3要素を揃える。

---

## 5. 練習／本番UI・書き出し・PDF取込仕様

1. **練習／本番モード切替（`stageMode`: `"practice" | "live"`）**:
   - 初期値は `"practice"`（`prefs` に保存）。`"live"` 選択時は録音ドック・リフレクションドック・台本編集ボタンを非表示化し、本番中の誤操作を防ぐ。
   - 録音ドックの補助操作（ファイル読込・パート保存・通しWAV・全体ZIP・削除）は「音声管理・書き出し」ドロップダウンへ格納する。
2. **タイムキーパー＆尺チェック**:
   - スライド予定範囲と経過秒数から `巻き（-0:XX）` / `押し（+0:XX）` をリアルタイム算出し、残り `warnBeforeSec` 以下または目標超過時は画面外周へ視覚警告を表示する。
   - 日本語標準発話速度 **300字/分**（5文字/秒）で各スライド台本の推定秒数を算出し、目標時間×1.15かつ+5秒以上を超過した場合に尺オーバー警告を表示する。
3. **PPTX 発表者ノート埋め込み**:
   - `.pptx` 書き出し時、各スライドに対応する `ppt/notesSlides/notesSlideN.xml` を生成し、該当スライドのステップ別台本・キュー・補足メモを発表者ノートへ自動埋め込みする。
4. **PDF 1ファイルからのスライド取り込み**:
   - 同梱の `vendor/pdf.min.js`（`pdfjs-dist@3.11.174`）をPDF選択時のみ遅延ロードし、ブラウザ内Canvas（最大 **50ページ**・合計サイズ上限 **50MB**）でPNG画像スライドへ変換する（サーバー送信ゼロ・`file://`環境ではメインスレッド描画へフォールバック）。

---

## 変更履歴
- `[2026-12-16]` 初版仕様策定・`presenter-studio` 汎用システム実装（非公開分離運用・`BRIDGE_JS` 自動注入・意味付けモーションCSS共通化）
- `[2026-12-16]` 一般公開・生成AI前提拡張（AIプロンプト生成＆貼付作成・Gemini BYOK直接生成・AI修正プロンプト・画像スライド取込・`.presenter.json` 保存＆ローカル履歴・`iframe` サンドボックス隔離・GitHub Pages `.nojekyll` 対応）
- `[2026-12-18]` UI密度切替（練習／本番・音声メニュー集約・`?`ショートカット一覧）・タイムキーパー巻き押し＆尺オーバー自動警告・PPTX発表者ノート連携・AIパーサー寛容化＆Geminiモデル拡充・PDF 1ファイル取込を追加（Why: 発表本番の誤操作防止、作成・リハーサル効率、PowerPoint運用互換性を高めるため）
