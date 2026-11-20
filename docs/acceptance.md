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

## 2026-11-20 完整候選 rc.3 補驗

完整映像 `0.1.7-rc.3` 的識別為 `sha256:7c985342bb82c3dd14fa2922168de70dd20a2c7f0b965ad083ec73f1574e5067`。本次沿用 rc.2 的完整應用／工具層，重建並替換前端，未重裝工具鏈；固定 Node 基底與本機 build tag 的 digest 相同。`prepare-source.py` 另補上帶 `--platform` 的 Node 建置層固定 digest，避免後續 clean build 跟隨浮動 tag。映像未發布，HA 現行 0.1.4 與回復備份未變更。

以實際完整應用與 Chromium 158、全新合成資料及模擬 Supervisor 傳輸進行：

- 14 個設定頁，加自動化、團隊圖、已發布應用，共 17 頁導覽／內容載入通過；不是每個業務操作均已驗證。
- 瀏覽器畫面串流的相對字串與絕對 URL 物件兩種 WebSocket 建構方式都連線並收到 2,257 bytes 的實際畫面；它們是同一個瀏覽器串流端點，不能算兩種裝置串流均通過。
- 沒有未捕捉的瀏覽器例外、應用請求未跳出 Ingress 子路徑，沒有 OOM；測試容器、網路及臨時配對資料清理成功。
- rc.1 的串流實際關閉碼 4503／`need=container`，由 rc.2 明確啟用容器瀏覽器模式修復。rc.2 又發現兩次 `/app-icon.svg` 越出 Ingress 並回 404；rc.3 以明確路徑 helper 修復並重新驗證。

資料生命週期使用同一個 rc.3 映像、無網路實例，經真實 API 建立 bot、對話串、聊天室與一則文字訊息、設定、PNG 附件、文字檔及配對 session。停止再啟動後逐項讀回；再停止、冷封存、還原到另一個 root 擁有的資料目錄並開新容器，逐項內容與附件雜湊一致，資料擁有者修復成功。Claude／Codex 檔案是明確標示的合成憑證，只驗證檔案保存，不代表真實登入恢復。

機器可讀證據與精確來源雜湊見 [candidate-rc3-20261120.json](validation/candidate-rc3-20261120.json)。重現命令：

```sh
export EXPECTED_IMAGE_ID=sha256:7c985342bb82c3dd14fa2922168de70dd20a2c7f0b965ad083ec73f1574e5067
bash scripts/test-candidate-browser.sh woowtechbot-candidate:0.1.7-rc.3 /path/to/browser-evidence
bash scripts/test-candidate-lifecycle.sh woowtechbot-candidate:0.1.7-rc.3 /path/to/lifecycle-evidence
```

尚缺的外部條件與未驗範圍：

- 完整映像的實際 HA 安裝／更新、Supervisor 完整備份還原與主機重啟／負載。ws97 可用空間不足，不強裝、不刪既有資料；需要容量足夠且獲授權的完整 HA 測試環境與重啟窗口。
- 原生手機 App 掃碼、閒置重連，以及實體 USB 手機／scrcpy 畫面串流。builder 沒有授權連接的實體手機；此輪 `/api/usb-phones` 回 404，沒有以替身畫面冒充通過。
- 真實 Claude／Codex 帳號登入恢復、完整功能在新候選的端到端比對、HA 商店與固定版本映像發布。
- 首次 email 與配對管理頁仍待實作；Mailcow 實寄仍需要專用寄信接法、受控收件者及原授權流程。設計已參考 PaaS 預覽，見 [登入與配對研究](pairing-options.md)。

本輪不涉及 Odoo bot 隔離或 MCP 整合；這兩者不作為上述驗收的前置條件。
