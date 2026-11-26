# HA Android Direct 遠端推播候選（2026-11-26）

原 HA 安裝仍是 `0.1.7-rc.22`。其 owner loopback `GET /api/auth/session` 為 HTTP 200，`environmentId=de83c09e-aa48-4301-8f04-a8bf02c90c81`，但沒有 `woowtechAndroidPush` capability；原生 App 的持續連線通知不能當成 FCM。此頁記錄 rc.23 的準備與後續真機驗收邊界。

rc.23 在既有 0008、0016、0017 後精確套用 PaaS 共用 `0018-android-push.patch`，SHA256 `f53bca4f04622d5718fc01f3fcc2b85c7c1de1931aae9be1a7ac0edffdae322a`。它提供同源、限 client session 的裝置註冊路由、持久化通知佇列、撤銷與中繼協定。HA 選項 `android_push_enabled` 預設 `false`；開啟時必須同時設定本安裝專用的 43–128 字元 base64url credential 和無帳密／查詢的 `https://<relay>/v1/android-push`。外掛在啟動前拒絕不完整或不安全的設定，且關閉時不向 App 子程序傳遞 credential。Firebase sender 金鑰不放在 HA；中繼以自己的 WIF 身份呼叫 FCM。

目前共用修補已在 HA 固定上游乾淨重套；三個 Android push 測試檔 12/12 通過，HA 選項驗證 3/3 通過，既有 `scripts/check.sh` 通過。這些是來源／隔離測試，不表示原 HA 已收到 FCM。PaaS lab43/lab53 的 3818 真手機背景、冷程序收件與指定對話導頁已通過，但那是兩個獨立安裝身份，不能回填 HA。

真機驗收須按以下順序逐一留下伺服器與手機兩側證據：

1. 取得 rc.23 的不可變映像 digest，完成既有 HA 冷備份並核對 bot、session、設定指紋，升級後先保持推播 OFF。確認 `GET /api/auth/session` 出現 capability 但 `enabled=false`，舊登入和一般通知正常。
2. 中繼為上述 `environmentId` 建立獨立安裝憑證與受限 HTTPS 入口，核對 HA 容器到精確主機的 DNS、TLS、443 與錯憑證拒絕；不得共用 PaaS lab 或 Podman 的憑證。確認中繼保留其他安裝的註冊與撤銷紀錄。
3. 啟用 HA 選項後，Android Direct 一般包以獨立 HA profile 配對、完成真 FCM token PUT；由伺服器核對註冊為 `registered`，不記錄 token 或 cookie。App 背景且與 HA 無持續連線時，由 HA 既有通知事件產生真 FCM，手機收件後點擊，核對服務、bot、thread 與原對話一致。再測停止 App 程序但未 force-stop 的冷程序喚醒。
4. 測 token 輪換、登出撤銷、其他服務隔離與重啟後保留。若做人工中繼事件，要明確標示人工 fixture；仍須另測至少一次真模型完成通知。相機 QR 實掃與 Wi-Fi／行動數據切換另列手機驗收，不由 API 解碼或 Wi-Fi-only 平板代替。

未拿到中繼入口、HA 專屬安裝憑證與 Android 真機的步驟保持「未驗」，不把編譯、relay ACK 或 PaaS 收件當作 HA 送達。
