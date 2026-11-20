# 驗收範圍

本次為 HAOS 外掛。Odoo bot 身分隔離已由使用者取消；MCP 整合等使用者提供資訊再測，不列為發布前置條件。PaaS chart 與平台發布亦不屬於本案。

既有 0.1.4 在 HA 隔離測試實例完成工具 36/36、真實模型對話／工具／瀏覽器、長輸出與 Supervisor 部分備份還原。這些證據屬於原測試映像，不自動延伸到此新包裝的候選。

此候選仍須驗證：

- 完整映像在目標 HA 上的驗收；外部建置與工具重測已完成，見下方紀錄。
- 真實 HA 登入後的側邊欄、配對、刷新、串流、檔案與多頁操作。
- 原生手機 App 的配對、畫面與閒置重連。
- Claude Code／Codex 登入、重啟後登入保存。
- Supervisor 安裝、更新、完整資料備份還原及 HA 主機重啟。
- 在目標 HA 監測其他服務的並行負載測試。
- GHCR 固定版本映像、HA 商店與發布流程。

單元測試、模擬 Supervisor、精簡入口映像均不得算成上述完整驗收。

## 2026-11-20 外部完整映像驗證

使用固定上游 commit 與完整鎖定素材，在隔離 Docker VM 重建 `0.1.7-rc.1`，未在 HA 主機建置。映像識別為 `sha256:8ec97c8c53e4a795612f23f35590c613b62da363827bb9e19900bcc43d5f2702`，amd64 manifest 為 `sha256:39feb78b8c74a547bc8138a9bdb790c05b484af9364f32e0884cab60ca7ddf8b`。

`scripts/verify-image.sh` 在 2 CPU／4 GiB、無外部網路、全新資料目錄的容器通過：

- 完整工具 36/36，含實際文件、PDF、OCR、圖片、影音和資料處理。
- 繁中字型、Word 目錄更新、三份並行轉 PDF，以及 Polars 相容模式實算。
- 應用健康檢查、OSS edition、未配對 API 403、非 Supervisor 來源的 Ingress 403。
- Claude Code 2.1.327、Codex 0.170.0 可執行；本次未登入模型帳號。

此紀錄不包含真實 HA Ingress、原生手機、SMTP 實寄、模型呼叫、備份還原或 HA 主機重啟，也不是正式發行核准。

## 2026-11-20 真實 HA 側邊欄

在專用 HA ws97 經真實帳密登入，Supervisor 安裝隔離的 `0.1.6-test` 精簡入口映像，點擊真正的側邊欄連結後完成配對、未配對 API 拒絕、SSE、附件上下載內容相同、iframe 刷新保留登入及登出撤銷。HA 測試登入的 refresh token 也已撤銷。機器可讀結果見 [本次結果](validation/ha-ingress-20261120.json)。

實機中 `launcher.cjs` 與 `ingress-path.cjs` 的 SHA-256 與此程式庫一致。仍須在完整映像測多頁及兩類 WebSocket；本次未測原生手機或 HA 主機重啟，也未連模型或 MCP。
