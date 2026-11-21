# 原生手機閒置重連驗收

2026-11-22 的設備枚舉結果：本機 `adb devices` 為空；既有授權設備工具 `mcp__rea__list_adb_devices({})` 亦回報 `devices: []`，ADB 版本為 `34.0.4-debian`。REA 證據識別為 `ev_918901348f6e963a9355f45cf00567b44b161a08a18dbc0c9e9dbb31a53ef1af`。沒有候選設備可確認授權，因此未呼叫 `inspect_adb_device`、啟動 App、控制手機或擷取私人畫面。未發現可用的 iOS 設備枚舉工具；這不表示已排查其他主機或所有手機。

**原生 App 實機驗收仍受阻：需要明確授權的 Android／iPhone、原生 App 及實際操作者，完成掃碼、閒置／鎖屏後喚醒與網路斷線恢復。** 本輪沒有原生手機實機通過結果；沒有用瀏覽器裝置模擬、mock 或合成 fixture 代替。

本文件與程式處理手機 session／SSE。受測環境為 `local_woowtechbot 0.1.7-rc.11`，已跨公開 Cloudflare（CF）入口完成真實 HA 的 protocol/server-side 驗收。Claude／Codex 登入及恢復結果見[模型驗收](engine-auth-recovery.md)。

## 固定上游契約

來源是唯讀的 `/home/woowtechcluster1/work/woowtechbot-publish-research-20261121/OpenMausBot`，commit `b832de78c43c8d76e92d6f50fb1a8d33be364480`。

| 來源 | 可驗證的契約 |
| --- | --- |
| `server/index.ts:12588`、`packages/phone-protocol/src/pairing-code.ts` | 原生 `POST /api/pair` 接受 `credential`、`deviceName`、`pairRequestId`；回傳 bearer `token`、`device`、`serverName`。使用單次 `omb_pair_` credential，不能使用 cookie-only 瀏覽器登入邀請或既有使用者 token。 |
| `server/index.ts:12674`、`server/request-auth.ts:651` | `GET /api/auth/session` 提供 session id、label、scopes、期限、`via` 與 `environmentId`；原生路徑應為 `kind: session`、`via: bearer`。 |
| `server/index.ts:14581`、`server/sse-fanout.ts:46` | `/api/events` 的第一個 data frame 是 `hello`，含 `cursor` 與 `resumed`。預設 15 秒送無 event id 的 `ping`；comment keepalive 不能代替可見心跳證據。 |
| `server/index.ts:14603`、`server/host/sse-replay.ts` | `Last-Event-ID` 優先於 `?since=`。游標含每次啟動更換的 stream id；無效／其他啟動的游標回 `resumed: false`，由客戶端重新取快照。buffer 受 500 frames／8,000,000 chars 限制，且授權範圍可能影響 resume。 |
| `src/lib/live-events.ts` | Web 共用客戶端以 40 秒判斷過時，重試 500 ms 至 10 秒；focus／online／visibility 喚回時恢復。這份 repo 沒有手機 App 的 Kotlin／Swift 主程式，不能由 Web 行為推定原生背景生命週期已通過。 |
| `server/index.ts:12701`、`server/request-auth.ts:688` | logout 只撤銷目前 bearer 的 session；舊 token 再查 session／SSE 必須回 401 與上游的 expired-or-revoked 拒絕。 |

## 公開 HA 協定實測結果與執行方式

程式為 [scripts/test-phone-reconnect-live.mjs](../scripts/test-phone-reconnect-live.mjs)，需 Node.js 22+，不需安裝套件。2026-11-22 驗收執行者在主工作樹整合後，實際跨公開 CF 入口執行，結果為 **`PASS_PROTOCOL_ONLY`**、`evidenceClass: protocol/server-side`、`mode: live`。機器可讀來源保存於[公開 CF 協定證據](validation/remaining-ha-acceptance-20261122.json)的 `phone_protocol`，只保留脫敏結果。

| 項目 | 真實公開 HA 執行結果 |
| --- | --- |
| 公開端點與身分 | 健康檢查、匿名 session／SSE 拒絕、手機配對 wire 契約均通過；TLS 憑證驗證與預期 HA `environmentId` 比對為 true。 |
| 已連線閒置 | 實際觀察 **65,005 ms（65.005 秒）**，收到 **4 個 ping**，最大 ping 間隔 15,001 ms，之後主動關閉客戶端 socket。 |
| 斷線期間 | 實際 **45,020 ms（45.020 秒）**，期間發出請求數為 0。 |
| session 保存 | 斷線後 session id、bearer credential 與 scopes 均相同，HA identity 再次比對通過。 |
| header resume | `Last-Event-ID` 續接回 `resumed: true`，並優先於刻意衝突的 query 游標；重連後收到 1 個 ping。 |
| query resume | 僅用 `?since=` 續接回 `resumed: true`，重連後收到 1 個 ping。 |
| 其他 stream id 的游標 | 回 `resumed: false` 並收到 1 個 ping，符合要求重新取快照的 server 契約；未驗客戶端快照載入。 |
| session 撤銷 | `cleanup.status: CONFIRMED_REVOKED`；logout 已確認，舊 bearer 對 session 與 SSE 皆被拒，`recoveryRetained: false`。 |

本次結果的 **`nativeMobileAcceptance` 仍為 `NOT_TESTED`**。65 秒與 4 個 ping 證明公開 CF 路徑上的串流持續可用；45 秒斷線、resume 與撤銷證明 server 契約成立。執行者是 Node.js 協定程式，沒有原生 App／實體手機的鎖屏、背景暫停、OS 回收連線、secure storage、喚醒或 Wi-Fi／行動網路切換證據，不能延伸為手機生命週期通過。所有受測串流的 `sequencedEvents` 都是 0，也不能宣稱已驗證離線訊息補送或 exactly-once。

live 模式固定連到 `https://woowtechbot-ha.woowtech.io`，驗證 TLS 憑證、不跟隨 redirect，也不接受其他 origin、路徑、URL 帳密或任意 header。驗收執行者必須從已授權的 HA 本機／可信管道獨立取得 `environmentId`，避免只憑公開健康頁宣稱連到指定 HA。該值僅在記憶體比對，不輸出。此程式不驗證外掛版本；rc.11 的安裝證據由驗收執行者維護。

驗收執行者準備一個**專供本次測試、尚未使用的手機 credential**，以及尚不存在的 recovery 檔案路徑。程式自行產生 `ha-phone-reconnect-<UUID>` label 與交換 attempt id，只建立及撤銷自己的 session。不能傳入既有帳號 session；不需要 HA 登入密碼、MCP 私密網址或模型憑證。

JSON 輸入格式如下；尖括號為需替換的佔位符。輸入檔應放在權限 0700 的私人目錄並設為 0600，勿放進 repo 或 CI artifacts。

```json
{
  "mode": "live",
  "expectedEnvironmentId": "<從可信HA獨立取得的environmentId>",
  "pairingCredential": "omb_pair_<43個base64url字元>",
  "recoveryFile": "/absolute/private/phone-recovery.json"
}
```

用 stdin 執行，secret 不進 argv；也接受已設定好的 `PHONE_RECONNECT_INPUT_JSON` 環境變數。不讀取其他登入快取、dotenv、遠端憑證或裝置內容。

```sh
node scripts/test-phone-reconnect-live.mjs < /absolute/private/phone-input.json > /absolute/evidence/phone-protocol.json
```

預設觀察已連線閒置 65 秒（至少兩個 ping），主動 destroy 客戶端 socket 後，保持 45 秒完全不送請求，再用同一 bearer 檢查 session 與重連。live 模式 `idleMs` 最低 45000、`disconnectedMs` 最低 40000，liveness 固定 40000 ms；兩個閒置值上限一小時。`requestTimeoutMs` 預設 15000、範圍 1000–60000。每 30 秒 stderr 只輸出固定 stage 的 JSON 進度；stdout 只有一個脫敏 JSON 結果。

驗證範圍為：

1. 公開健康端點可達，匿名 session 與 SSE 被拒。
2. 真正的 `/api/pair` 回應與 native bearer session 契約成立，且 `environmentId` 與可信 HA 觀察相同。
3. 已連線閒置期間持續收到有效 ping；斷線期間不送請求；之後 session id、label、scopes 與原 bearer 身分相同且未過期。
4. 使用保留的游標以 `Last-Event-ID` 重連，明確收到 `hello.resumed: true` 與 ping；刻意衝突的 query 游標確認 header 優先。另確認 query-only resume，以及其他 stream id 回 `resumed: false`。
5. finally 撤銷專用 session，舊 bearer 對 session 與 SSE 都收到上游精確的撤銷拒絕，才算清理成功。

程式不修改 bot、對話、模型設定、HA／CF／帳號或 Odoo。SSE 設定 `screens=off`；其他推送內容只在記憶體解析協定必要欄位，輸出只保留計數、時間及布林結果。回應 body、錯誤訊息、token、credential、session／environment id、伺服器名稱均不寫入結果。

## 結果判讀與清理

| 結果 | 意義 |
| --- | --- |
| `PASS_PROTOCOL_ONLY` | 指定公開 HTTPS 與 HA identity 比對、上述協定步驟及清理均有直接證據。只代表 protocol/server-side。 |
| `PASS_SYNTHETIC_ONLY` | 僅 loopback 合成 fixture 通過；不能算 HA、原生 App、實機或真訂閱驗收。 |
| `PASS_CLEANUP_ONLY` | 只完成 recovery 的 session 撤銷，不表示重連已通過。 |
| `FAIL`／exit 1 | 任一步驟失敗、證據不足或清理無法證明；有固定 `failure.stage`、`failure.code`，未跑的 check 保持 `NOT_RUN`。 |

每份結果皆含 `nativeMobileAcceptance: NOT_TESTED`。僅建立連線、看到 hello、comment、HTTP 200、session 名稱相同或 logout 200 都不構成通過。沒有操控 bot 產生離線事件，因此 **離線訊息實際補送、exactly-once、客戶端快照載入、原生 secure storage、App 鎖屏／喚醒與網路切換仍未證明**。`resumed: true` 僅證明 server 接受游標續接；全域 sequence 可能因權限過濾跳號，不能拿來推定訊息完整性。此處的 session 保存只涵蓋本次閒置與斷線，不涵蓋伺服器重啟或冷還原。

發送配對前，程式以 exclusive-create 建立 0600 recovery JSON；取得本次 token 後以 0600 暫存檔及 rename 更新。該檔**含本次測試用 secret**，不可輸出、貼上或當一般驗收 artifact 上傳。自動清理確認後刪除它；來源輸入檔仍由驗收執行者自行刪除。SIGINT／SIGTERM 會進入 finally 清理；SIGKILL、主機斷電與斷網無法保證即時撤銷。

若結果為 `cleanup.status: UNCONFIRMED_PARENT_ACTION_REQUIRED` 或 `RECOVERY_REMOVE_FAILED`，保留 recovery，修復可達性後用同一程式只做撤銷：

```sh
node scripts/test-phone-reconnect-live.mjs < /absolute/private/phone-recovery.json > /absolute/evidence/phone-cleanup.json
```

cleanup 會檢查 recovery 檔非 symlink、0600、目前 uid 擁有、單一 hard link，並核對本次 label／attempt／credential。只有目前 bearer session 的 label 精確等於本次隨機 label 且為 bearer，才會登出；不呼叫列出所有 session 或任意 session DELETE。如果配對回應遺失，會以相同 attempt 重取後立即撤銷，不將該失敗改判為重連通過。

2026-11-22 的 session／清理靜態審查未發現需修正、會影響既有 session 的程式問題：run 模式拒絕輸入既有 `sessionToken`，不帶 cookie、不使用瀏覽器登入替換流程，也不送 `replacesToken`；只用本次配對所得 bearer，核對隨機測試 label 後呼叫當前 session 的 logout。撤銷須再驗舊 bearer 的 session 與 SSE 拒絕，不能只憑 logout 200。本輪沒有修改腳本；中斷、斷網與交換 replay 過期的清理限制仍依下段處理。

上游交換 replay window 只有 60 秒；若配對回應遺失、沒有 token，且 replay 已過期，程式必須回報未清理。此時驗收執行者需透過已授權的可信 HA 管道，依結果中的完整 `testLabel` 精確尋找／撤銷該測試 session，確認不存在，才能結案；不得批量刪除或撤銷其他 session。若 recovery JSON 因突然中斷損壞也採此流程。對 `RECOVERY_REMOVE_FAILED`，先確認舊 token 已撤銷，再由驗收執行者刪除本次 recovery／可能殘留的 `.pending-*`，不刪其他檔案。

## 本機合成自測

```sh
node --test scripts/test-phone-reconnect-live.test.mjs
node --check scripts/test-phone-reconnect-live.mjs
git diff --check
```

fixture 使用獨立的 loopback HTTP server 與純合成 session，無法連公開 HA。覆蓋正常重連、錯誤端點／identity、匿名繞過、非 bearer、過期／漂移 session、缺 hello／ping、壞 cursor／JSON、提前關閉、resume 不成立、header 被忽略、假 logout、撤銷後 SSE 仍可讀、gateway 拒絕不能代替撤銷證據、配對／logout 回應遺失、獨立 recovery、取消清理及 argv／輸入脫敏。測試結果僅驗證驗收程式本身，不能抵銷上方實機缺口。

2026-11-22 既有本機結果：Node `v22.23.4`，合成自測 **29／29 通過、0 failure、0 skip**；語法與新增檔案 whitespace 檢查通過。合成測試已納入 CI；真實公開 HA 協定結果另列於上方，不以 fixture 冒充實機。
