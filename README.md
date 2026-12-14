# 待辦清單 PWA

手機優先的雙頁籤清單。在同一個 App 切換藍色的「待辦事項」與綠色的「購買清單」。網站部署到 HTTPS 後，可從手機瀏覽器加入主畫面。

## 主要功能

- 「待辦事項」中，每筆待辦可直接輸入名稱，並用名稱左側的核取方塊標記完成。下方可選日期，也可按「清除日期」還原。既有子項目與照片會保留。
- 選好日期後，可設定「每日」、「每月」或「每年」重複。勾選當期後，日期會依原排定日期推進一個週期，並回到未勾選狀態。若下一期的月份沒有原設定的日期，先用該月月底，之後有該日期時再恢復。
- 待辦設定維持兩列，第一列為日期與時間，第二列為重複與「多久通知」。通知時間以裝置當地的到期日期與時間為準。選擇準時或提前通知後，已啟用推播的裝置會將排程同步至通知服務。重複待辦進入下一期時沿用時間與提前量。
- 重複待辦每次勾選完成時，卡片會依序切換到下一個顏色。重新開啟後會保留上次的顏色。
- 重複待辦依裝置的當地日期判斷，到期當天或逾期後才可勾選。跳到下一期時，若日期還沒到，會再次鎖定勾選。單次待辦可提前完成。
- 「購買清單」可按商家新增品項與數量。清除已完成或已買時，只會清除目前頁籤的勾選項目。
- 點卡片底部的「移到購買」或「移到待辦」可移動整組清單，項目、數量與照片會一同保留。刪除整張卡片的垃圾桶也在底部。
- 在購買清單新增或編輯品項時，數量欄位於品名右側，可直接輸入數字。手機上點畫面空白處可收起輸入鍵盤。
- 直接編輯品名。勾選後，品項會移到該商家清單的下方。
- 點品項列最右側的相機圖示，選「選擇照片」可從相簿或檔案挑選，選「開相機拍照」會請手機開啟後置相機。有照片的品項會在下方顯示縮圖，點一下可放大。再次點相機可更換照片，也可用縮圖旁的垃圾桶移除。
- 手機上從品名或勾選區往左滑，會露出垃圾桶，點一下才會刪除。往右滑或點其他位置可收起。
- 清單下方顯示「長按可拖曳排序」。手機上，長按待辦或商家卡片的空白處，等卡片浮起並略微透明後上下拖曳。用滑鼠時，左鍵按住卡片空白處即可直接上下拖曳。用鍵盤時，以 Tab 聚焦卡片後按上下方向鍵。卡片順序會自動保存。購買品項依清單原有順序顯示，已買品項仍在商家清單下方。
- 可刪除單一品項、刪除商家及其品項，或一次清除已購買項目。刪除後約五秒內可點「復原」。
- 網站固定使用白色背景。清單存在 `localStorage`，照片壓縮後存在目前裝置的 `IndexedDB`。照片可離線查看，各裝置的清單和照片分開保存。清除網站資料也會移除照片。
- 首次連線且完成快取後，可以離線開啟清單。

## 檔案

| 檔案 | 用途 |
| --- | --- |
| `index.html` | 介面、樣式、清單操作及資料儲存 |
| `photos.js` | 品項照片壓縮與本機儲存 |
| `push.js` | 通知時間計算、手機訂閱與提醒同步 |
| `server.js`、`package.json` | Node 通知 API、SQLite 排程與 Web Push 傳送 |
| `worker.js`、`wrangler.toml`、`migrations/` | Cloudflare 通知端點、每分鐘排程與 D1 資料表 |
| `cloudflare-secrets.js`、`push-protocol.js` | 產生 Cloudflare 推播金鑰和啟用碼、驗證推播資料 |
| `manifest.webmanifest` | PWA 名稱、顯示模式、啟動網址與圖示 |
| `sw.js` | 預先快取頁面資源，離線時從快取載入 |
| `icon-192.png`、`icon-512.png` | 網站及主畫面圖示 |

## 在 GitHub Pages 發布

1. 將 `index.html`、`photos.js`、`push.js`、`sw.js`、`manifest.webmanifest`、`icon-192.png`、`icon-512.png` 和 `README.md` 放在儲存庫的 `main` 分支最上層。靜態檔可直接發布。
2. 在儲存庫開啟 **Settings → Pages**，將 **Source** 設為 **Deploy from a branch**，選擇 **`main` → `/(root)`**，然後按 **Save**。
3. 發布完成後，在同一頁點 **Visit site** 開啟 HTTPS 網址。 [GitHub Pages 設定說明](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## 本機預覽

安裝 Node.js 22.14 以上後，在專案根目錄執行：

```sh
npm install
npm run dev
```

開啟 [http://127.0.0.1:8000/](http://127.0.0.1:8000/)。使用 `npm test` 執行通知排程和離線程式測試。

## 在 Cloudflare 免費方案啟用背景通知

1. 從 VS Code 的專案終端機執行 `npm install`，再執行 `npx wrangler login`，在瀏覽器登入 Cloudflare。使用 Workers Free 與 D1 免費額度即可。[Workers 方案限制](https://developers.cloudflare.com/workers/platform/limits/) · [D1 用量與價格](https://developers.cloudflare.com/d1/platform/pricing/)
2. 執行 `npx wrangler d1 create shopping-reminders`，把輸出的 `database_id` 填入 `wrangler.toml`，再執行 `npx wrangler d1 migrations apply shopping-reminders --remote`。[D1 指令](https://developers.cloudflare.com/workers/wrangler/commands/d1/)
3. 初次部署時執行 `npm run push:secrets -- https://你的帳號.github.io mailto:你的信箱`。網址填 GitHub Pages 的來源，後面不加儲存庫路徑或斜線。請妥善保管產生的 `.push-data/cloudflare-secrets.json`，重新生成金鑰會使既有訂閱失效。
4. 執行 `npx wrangler deploy`。初次部署時，再執行 `npx wrangler secret bulk .push-data/cloudflare-secrets.json`。開啟 `https://你的服務.workers.dev/api/push/config`，確認回應含 `publicKey`，而且 `requiresKey` 為 `false`。[Wrangler 部署與秘密設定](https://developers.cloudflare.com/workers/wrangler/commands/workers/)
5. 把 Worker 的 HTTPS 網域填入 `index.html` 的 `reminder-api-origin`，例如 `https://shopping-reminders.你的子網域.workers.dev`，再更新 GitHub Pages。保留原本的前端網址可沿用這台手機原有的清單資料。
6. iPhone 從主畫面開啟清單，點待辦頁底部的「啟用通知」並允許通知。新增一筆 3 分鐘後到期的待辦，選「準時」，等畫面顯示通知已啟用再關掉清單試收。Worker 每分鐘檢查排程，送達仍取決於排程觸發、網路與手機設定。[Cloudflare 排程](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

公開啟用時，註冊按來源 IP 每分鐘限制 3 次，同步按裝置每分鐘限制 12 次，每台裝置最多同時排程 100 筆提醒。Cloudflare 頻率限制按機房近似計數。[Workers 頻率限制](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)

既有 Worker 更新為公開啟用時，執行 `npx wrangler deploy` 即可套用。保留現有 VAPID 金鑰與 D1 資料庫。若要重新要求啟用碼，將 `PUSH_PUBLIC_ENROLLMENT` 改為 `"false"`，確定 Worker 仍有 `PUSH_ENROLLMENT_KEY` 秘密後重新部署。

通知服務只接收此裝置的推播訂閱、待辦名稱和提醒排程。購買清單與照片留在裝置。離線修改後，請在恢復連線時開啟清單，讓改期或取消通知同步至伺服器。

## 自行架設 Node 通知服務

若使用自己的 Node 主機，可執行 `npm start`。對外部署時提供 HTTPS，設定 `PUSH_ORIGIN`、`PUSH_CONTACT`、`PUSH_ENROLLMENT_KEY`，並讓 `PUSH_DATA_DIR` 指向持久儲存空間。預設本機資料位於 `.push-data/`。同站部署時 `reminder-api-origin` 可留空。

## 在手機安裝

- **iPhone**：用 Safari 開啟已部署的網址，從「分享」選「加入主畫面」。
- **Android**：用 Chrome 開啟已部署的網址，從瀏覽器選單選「安裝」。
