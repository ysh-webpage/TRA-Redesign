# TRA-Redesign (Vuetify 3)

使用 **Vue 3 + TypeScript + Vuetify 3 + Vite** 復刻 [`tra_query`](../tra_query) 所有功能與台鐵 e訂通 v2.2.6 API 邏輯的網頁前端專案。

## 已復刻功能

1. **班次時刻與優惠 (`POST /pts133/queryByNomalNew`)**：起訖站自動完成（支援 `台`/`臺` 正規化、站碼、中文/英文、縣市與對調）、時段／車種／轉乘策略篩選，並解析大學生／早鳥具體折數與估算票價。
2. **剩餘座位查詢 (`POST /pts131/qryseat/time` & `/pts131/qryseat/trnno`)**：依是否輸入車次自動切換端點、顯示有座／站票與大學生／早鳥具體幾折（`大學生75折(約XXX元)`）。
3. **依車次查詢停靠動態 (`POST /pts134/queryByTrainNo`)**：自動以 `yyyy-MM-dd HH:mm:ss` 送出 `trnDate`，展開停靠站順序、到離站時刻與誤點／優惠資訊。
4. **大學生 / 早鳥折數查詢 (`POST /queryDiscountInfo`)**：對應 App 預設參數 `mile=400`、`seatKindCode=0`，查詢具體折扣倍率與中文折數。
5. **售票日期查詢與執行前檢查 (`POST /commons`、`POST /defParam`)**：顯示開放購票日期區間、時刻表查詢天數上限、當日訂票截止時間，且在執行上述查詢前自動檢查乘車日是否已開放購買（可於右上角設定切換「略過購票日期檢查」）。
6. **離線 240 站代碼總覽 (`stations.json` + `/allStation`)**：搜尋車站、篩選縣市／兩鐵支援並一鍵設為起訖站。
7. **自動盯票與瀏覽器通知（「盯票通知」分頁）**：定期輪詢 `pts131/qryseat/*`（每次皆先向 `/commons` 檢查是否可購買），支援僅盯有座／含站票／僅限大學生優惠／尚未開賣先待命、防重複提醒、Web Notification 桌面通知、Web Audio 提示音與標題列提醒。
8. **Dry-Run / Header 參數設定 / 離線模擬預覽**：右上角「連線與參數」抽屜對應 `--hash-algo`、`--token`、`--recaptcha-token`、`--device-id`、`--lang`、`--dry-run`、`--skip-date-check`，並內建 Vite `/api/tra` 代理以解決瀏覽器 CORS 限制。

## 安裝與啟動

### 開發模式（純前端，僅分頁內運作）

```bash
cd TRA-Redesign
pnpm install
pnpm dev
```

### 啟用「關掉網頁也能通知」的後台盯票 + Web Push

```bash
cd TRA-Redesign
pnpm build
pnpm start
```

打開 `http://127.0.0.1:8787` 後，在「盯票通知」分頁點選 **「啟用關頁推播 (Web Push)」** 並建立任務，即可在關閉網頁分頁後持續於背景輪詢，有票時透過 Service Worker (`/sw.js`) 或 Webhook 推送系統通知。若需搭配 `pnpm dev` 熱重載，則另開終端機執行 `pnpm server` 即可（`vite.config.ts` 已將 `/api/bg` 代理至 `127.0.0.1:8787`）。

## 測試與建置

```bash
pnpm test
pnpm build
```
