# 購物清單 PWA

手機優先的購物清單。可以按商家整理品項，記下數量，採買時逐項勾選。網站部署到 HTTPS 後，可從手機瀏覽器加入主畫面。

## 主要功能

- 建立與重新命名商家，在各商家清單中新增品項和數量。
- 新增或編輯品項時，可直接輸入數量，也可用「−／＋」逐一調整。手機上點畫面空白處可收起輸入鍵盤。
- 直接編輯品名。勾選後，品項會移到該商家清單的下方。
- 手機上從品名或勾選區往左滑，會露出垃圾桶，點一下才會刪除。往右滑或點其他位置可收起，拖曳排序仍使用六點手把。
- 用六點手把拖曳品項來排序，也可用 Tab 聚焦手把後按上下方向鍵。待買和已買項目各自排序，順序會自動保存。
- 可刪除單一品項、刪除商家及其品項，或一次清除已購買項目。刪除後約五秒內可點「復原」。
- 隨系統切換淺色或深色。清單使用瀏覽器的 `localStorage` 儲存，各裝置使用各自的清單。
- 首次連線且完成快取後，可以離線開啟清單。

## 檔案

| 檔案 | 用途 |
| --- | --- |
| `index.html` | 介面、樣式、清單操作及資料儲存 |
| `manifest.webmanifest` | PWA 名稱、顯示模式、啟動網址與圖示 |
| `sw.js` | 預先快取頁面資源，離線時從快取載入 |
| `icon-192.png`、`icon-512.png` | 網站及主畫面圖示 |

## 在 GitHub Pages 發布

1. 將表中的五個檔案和 `README.md` 放在儲存庫的 `main` 分支最上層。原始檔可以直接發布。
2. 在儲存庫開啟 **Settings → Pages**，將 **Source** 設為 **Deploy from a branch**，選擇 **`main` → `/(root)`**，然後按 **Save**。
3. 發布完成後，在同一頁點 **Visit site** 開啟 HTTPS 網址。 [GitHub Pages 設定說明](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## 本機預覽

若電腦已安裝 Python 3，可在 `index.html` 所在的資料夾執行：

```sh
python -m http.server 8000 --bind 127.0.0.1
```

開啟 [http://127.0.0.1:8000/](http://127.0.0.1:8000/)。若 Python 3 的指令名稱是 `python3`，可用 `python3` 執行同一指令。

## 在手機安裝

- **iPhone**：用 Safari 開啟已部署的網址，從「分享」選「加入主畫面」。
- **Android**：用 Chrome 開啟已部署的網址，從瀏覽器選單選「安裝」；若頁面顯示「安裝到裝置」，也可使用該按鈕。
