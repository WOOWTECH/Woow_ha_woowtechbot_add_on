# HA Android Direct 遠端推播候選（2026-11-26）

原 HA 安裝仍是 `0.1.7-rc.22`。其 owner loopback `GET /api/auth/session` 為 HTTP 200，`environmentId=de83c09e-aa48-4301-8f04-a8bf02c90c81`，但沒有 `woowtechAndroidPush` capability；原生 App 的持續連線通知不能當成 FCM。此頁記錄 rc.23 的準備與後續真機驗收邊界。

rc.23 在既有 0008、0016、0017 後精確套用 PaaS 共用 `0018-android-push.patch`，SHA256 `f53bca4f04622d5718fc01f3fcc2b85c7c1de1931aae9be1a7ac0edffdae322a`。它提供同源、限 client session 的裝置註冊路由、持久化通知佇列、撤銷與中繼協定。HA 選項 `android_push_enabled` 預設 `false`；開啟時必須同時設定本安裝專用的 43–128 字元 base64url credential 和無帳密／查詢的 `https://<relay>/v1/android-push`。外掛在啟動前拒絕不完整或不安全的設定，且關閉時不向 App 子程序傳遞 credential。Firebase sender 金鑰不放在 HA；中繼以自己的 WIF 身份呼叫 FCM。

共用修補已在 HA 固定上游乾淨重套；三個 Android push 測試檔 12/12 通過，HA 選項驗證 3/3 通過，既有 `scripts/check.sh` 通過。候選應用層由 GitHub Actions 建置，下載後以檔案雜湊核對，在原 HA 主機的獨立容器內疊到 rc.22 底圖；本機候選映像 ID 為 `sha256:cb83a8e7784ee4a1d04407e904a33d75a3bcd9d64f1a043cb97451795543fa31`，**尚未推送或部署**。候選的 smoke、portability 與工具測試共 36/36 通過；已配對 client session 回報 capability=1、enabled=false，MCP/入口檢查通過。GitHub Actions 沒有讀取原私有 GHCR 底圖的權限，因此完整映像在原 HA 主機隔離建置，CI 只建置應用層。

外部 relay `https://assistant-push-test.woowtech.io/v1/android-push` 已 Ready，使用 HA 環境 `de83c09e-aa48-4301-8f04-a8bf02c90c81` 專屬安裝身份。原 rc.22 容器曾以 HTTPS 進行合成註冊與撤銷；rc.23 隔離候選進一步以**真 client session**對 App API 合成註冊，取得 relay ACK200，然後由同一 session 登出，後續裝置 API 為 401。PaaS 於 2026-11-26 12:24:04Z 獨立唯讀確認該註冊 `2a24dd7f-225d-4013-ac6c-aa6f460d480a` 已為 revision 2 tombstone、token 已移除、事件數 0。這證明合成 token 的 App 登出撤銷串接，沒有送出 FCM。先前 `07a7d85b-3470-4416-8fa3-c163314122c8` 是人工補撤銷，不計入此項。PaaS lab43/lab53 的 3818 真手機背景、冷程序收件與指定對話導頁已通過，但它們是獨立安裝身份，不能回填 HA。

真機驗收須按以下順序逐一留下伺服器與手機兩側證據：

1. 取得 rc.23 的不可變映像 digest，完成既有 HA 冷備份並核對 bot、session、設定指紋，升級後先保持推播 OFF。用一個已配對的 client session 確認 `GET /api/auth/session` 出現 capability 但 `enabled=false`，舊登入和一般通知正常。owner loopback 的回應只含環境 ID，不列出此 capability。
2. 已完成的 HA 專屬憑證與受限 HTTPS 入口，在部署後再次核對 DNS、TLS、443、錯憑證拒絕與其他安裝註冊完整性；不得共用 PaaS lab 或 Podman 的憑證。
3. 啟用 HA 選項後，Android Direct 一般包以獨立 HA profile 配對、完成真 FCM token PUT；由伺服器核對註冊為 `registered`，不記錄 token 或 cookie。App 背景且與 HA 無持續連線時，由 HA 既有通知事件產生真 FCM，手機收件後點擊，核對服務、bot、thread 與原對話一致。再測停止 App 程序但未 force-stop 的冷程序喚醒。
4. 測 token 輪換、登出撤銷、其他服務隔離與重啟後保留。若做人工中繼事件，要明確標示人工 fixture；仍須另測至少一次真模型完成通知。相機 QR 實掃與 Wi-Fi／行動數據切換另列手機驗收，不由 API 解碼或 Wi-Fi-only 平板代替。

原 HA 仍維持 rc.22、推播 OFF。HA 真手機 token PUT、斷線／冷程序 FCM 收件、點擊導頁、相機 QR 實掃與行動網路切換仍未驗；不把編譯、合成 relay ACK 或 PaaS 收件當作 HA 送達。
