# Presenter Studio

汎用プレゼンテーション＆発表者UIシステム。  
システム本体（GitHub 管理）と、非公開のスライド・台本・録音データ（ローカル専用・`.gitignore` 除外）を物理分離して運用できます。

## 主な機能
- **発表者UI＋スライド連動**: ステップごとの台本・間（ポーズ）・トーン指示、次スライド予告
- **タイムキーパー**: 全体時間・現在スライド目安・現在ステップ目安の3段階進捗バー
- **意味付けモーション（`slide-motion.css`）**: `.pace-fast`（220ms）／`.pace-steady`（440ms）／`.pace-slow`（880〜1050ms）で表示速度自体に物語上の意味を持たせる演出＋`prefers-reduced-motion` 対応
- **パート別録音・連続再生・書き出し**: ステップ切替時の自動分割録音、IndexedDB永続化、通しWAV結合、全体ZIP一括書き出し
- **リフレクション**: ショートカット（`B` 要確認 / `M` メモ入力）によるステップ紐付きメモ＆修正指示コピー
- **OBS Studio 連動**: 別ウィンドウ出力（1280×720）およびクリーン投影モード（`F` → `H`）
- **BRIDGE_JS 自動注入**: 単体完結HTMLスライドを修正しても手動再埋め込み不要（読込時に自動注入）

---

## クイックスタート（ローカル起動）

Windows PowerShell:
```powershell
.\start.ps1
```

macOS / Linux:
```sh
./start.sh
```

ブラウザで `http://127.0.0.1:18733/` を開くと、`samples/demo/` の汎用テンプレートが表示されます。

---

## 非公開スライドをシステムに乗せて運用する方法

### 方法 1：`private/` フォルダに配置（推奨・日常運用向け）
`private/` 配下は `.gitignore` で除外されているため、GitHub へ誤ってプッシュされません。

1. `private/<project-name>/` フォルダを作成する
2. `project.json` とスライドHTML（単体HTML、または `css/slide-motion.css` + `js/slide-runtime.js` 利用HTML）を置く
3. 以下のいずれかで開く：
   - URL指定：`http://127.0.0.1:18733/?project=private/<project-name>/project.json`
   - 画面上部 **「案件を開く」** → パス欄に `private/<project-name>/project.json` を入力

### 方法 2：ブラウザ上でフォルダ選択・バンドルJSON読込（サーバー不要）
GitHub Pages 等にシステム本体を配置した場合でも、非公開スライドを外部サーバーへ送信せずに読み込めます。

1. 画面上部の **「案件を開く」** をクリック
2. **「フォルダを選択」** で `project.json` とスライドHTMLを含むローカルフォルダを選ぶ（またはドラッグ＆ドロップ）
3. 「ポータブルJSON書き出し」を使うと、設定とスライドHTMLを1つの `.bundle.json` にまとめて持ち運べます

---

## 新規スライドの作り方

`samples/demo/` をベースに複製して編集するのが最短です。

- **新規作成時**: `css/slide-motion.css` と `js/slide-runtime.js` を読み込み、要素に `anim` と速度クラス（`pace-fast` / `pace-steady` / `pace-slow`）および `data-delay` を付けます。
- **既存の単体HTMLを乗せる場合**: `.slide` / `buildGroups` / `syncToBeat` を備えた単体HTML、または既存の `(function(){ ... })();` 形式スライドであれば、`project-loader.js` が自動で `BRIDGE_JS` を注入してステップ連動させます。

詳細は [SPEC.md](./SPEC.md) を参照してください。

---

## GitHub へのアップロード手順

```bash
cd presenter-studio
git add .
git status   # private/ が含まれていないことを必ず確認
git commit -m "Initial commit: generic presenter studio"
git remote add origin https://github.com/<your-account>/<repo-name>.git
git push -u origin main
```
