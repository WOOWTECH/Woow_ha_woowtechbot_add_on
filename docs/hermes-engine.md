# Hermes 引擎（0.1.7-rc.17）

MausBot 的引擎清單本來就有 Hermes，但映像裡沒有 `hermes` 程式，所以一直顯示「未安裝」。rc.17 把 Hermes Agent v0.22.5（Nous Research，MIT）放進映像，[PR #23](https://github.com/WOOWTECH/Woow_ha_woowtechbot_add_on/pull/23)。PaaS 版是 paas-odoo-ci PR #770；兩邊的 Hermes 版本、安裝與啟動程式、受管設定檔、修補 0014 與 0015 都逐位元相同。

## 怎麼用

1. 升級到 rc.17 以上。MausBot 的 Hermes 會變成「可用」，但沒有任何模型可選，這是正常的：還沒有模型帳號。
2. 登入模型帳號（Hermes 自己的登入，不會用 Codex 或 Claude 的）：
   - ChatGPT：在外掛容器裡用 `maus` 身分執行 `hermes auth add openai-codex --no-browser`，打開它給的網址、輸入代碼核准。代碼 15 分鐘內有效，核准時請確認瀏覽器登入的是要用的那個帳號。
   - API 金鑰：例如 `hermes auth add openrouter --api-key <金鑰>`。
3. 設定預設模型：`hermes config set model.provider openai-codex`、`hermes config set model.default gpt-6.2-sol`。
4. 回到 MausBot 重新整理 Hermes 的模型，建立或切換 bot 時選 Hermes。

從 HA 的 SSH 外掛（需關閉保護模式）執行的完整寫法，容器名稱以實際安裝為準：

```
docker exec -it --user maus -e HOME=/data app_local_woowtechbot hermes auth add openai-codex --no-browser
```

不要執行 `hermes update` 或重新安裝；新版本隨映像更新。設定、登入和對話存在 `/data/.hermes`，會進 HA 的冷備份。

## 安全與預設

- 安裝在唯讀的 `/opt/hermes`，由 root 擁有；映像不含 Hermes 的瀏覽器套件，MausBot 自己的瀏覽器工具照用。
- **只用自己的登入**：Hermes 預設會借用並更新同一個 HOME 裡 Codex CLI 與 Claude Code 的登入。這些 refresh token 只能用一次，誰先更新，另一邊就被登出；HA 上三個引擎共用 `/data`。因此映像放了 Hermes 官方的系統層設定 `/etc/hermes/config.yaml`（root 擁有），固定 `auth.adopt_external_logins: false`；bot 和使用者都改不掉，`hermes config set` 會回「managed by your administrator」。
- 已安裝但還沒設定模型的 Hermes 不會被列為可選（修補 0014），新安裝的預設 bot 不會自動跟到還不能用的 Hermes。
- 收掉一個 Hermes 程序時，保留所有 Hermes 對話共用的背景程式（修補 0015，搬回上游 PR #6904）。
- Hermes 自己的使用統計（shared metrics）預設關閉，驗證會檢查它一直是關的。
- 核准模式跟其他 bot 一樣：設成「需要核准」時會跳核准卡，「完整存取」則直接執行。

## 驗收

映像 `ghcr.io/woowtech/amd64-woowtechbot:0.1.7-rc.17`：OCI index `sha256:60bd594e662656ac84926fefe53624e185049705c7529dc962e154a3fed8b6bf`，amd64 manifest `sha256:2d99267382db024d3a03906bd9eaeeaa7cb4d6dbf882be52e148d1c5ad2b762d`，config digest `sha256:1197e58d4fb5962f326c2ff2b18135ee164bd320bca8ad594c3b188e6c6e20e8`；原 HA 執行的就是這個 config digest。[機器可讀證據](validation/installed-ha-rc17-hermes-20261125.json)。時間都是台北時間 2026-11-25。

整套真模型與平板測試在 rc.16 跑完。rc.17 只有一處不同：「不借用登入」由改 Hermes 預設值換成上面的系統層設定檔。rc.17 重跑了全部離線驗證（建置機與 HA 主機）、升級核對、模型清單，以及一次真模型聊天。

| 項目 | 結果 | 證據 |
| --- | --- | --- |
| 候選映像（建置機、斷網） | **通過** | 工具 36/36、入口 403、OSS 版、document_read 三種格式（假模型）、PaaS 的 Hermes smoke、本倉庫的 `test-candidate-hermes.mjs`：唯讀安裝、使用統計關閉、假的 Codex／Claude 登入沒有被讀也沒有被改、設定前不提供模型、連跑三回合成功、共用背景程式沒被換掉、經 Hermes 的 `tool_search` 找得到 `attach_file` 與 `document_read`。 |
| HA 主機的 CPU（斷網） | **通過** | Celeron J6412，沒有 AVX。87 個原生模組沒有一個當掉；同一支驗證在 HA 主機上也通過，第一回合 26 秒、之後 0.6 秒。 |
| 升級 rc.14→rc.15→rc.16→rc.17 | **通過** | 公開網址每次停約 4～6 秒。升級前各做一次只含本外掛的備份（`520f101e`、`fb0bdc13`、`d50503c1`）。bot、登入裝置、已發布 App 的 ID、設定雜湊、本外掛與三個 CF 外掛的選項都不變。rc.15、rc.16 只裝過原 HA，沒有發布。 |
| 聊天與記憶 | **通過** | 真模型（ChatGPT Plus 帳號、`gpt-6-luna`）。第一句 13 秒；rc.17 再聊一次 12 秒，模型清單 18 個、沒有 Claude；外掛真的重啟後（9.6 秒恢復）仍記得先前的暗號 `ORCHID-5528`。 |
| 檔案工具與附檔 | **通過** | 寫檔、讀回、SHA-256（與本機計算一致）、`attach_file` 附到對話。第一次失敗是模型把工作資料夾編號打錯一個字，MausBot 拒絕附加那個資料夾的檔案；改用相對路徑即成功。 |
| 文件讀取 | **通過** | `document_read` 讀 PDF、XLSX、CSV，隨機標記與數值都正確（17／8／9 秒）。 |
| 發布網頁 | **通過** | `publish_app` 發布後，外網 `woowtechbot-apps.woowtech.io` 回 200、內容正確；下架後 404。 |
| 兩個 Hermes bot 分工 | **通過** | A 請 B 回指定文字，A 原樣轉回 `HERMES-DELEGATE-9182`。 |
| 需要核准 | **通過** | 要執行 `rm -rf` 時出現核准卡，等待期間資料夾還在，按允許後才刪除。Hermes 另外直接擋下 `rm -rf .` 這類會刪掉自己執行環境的指令。 |
| 一個對話被收掉時，其他對話不斷 | **通過** | 06:11:51 MausBot 因閒置收掉 A 的 Hermes 程序，它是共用背景程式（pid 269）的上層程序；背景程式沒有跟著結束，B 同時在跑的 150 秒工作照樣完成並回 `LONG-FINISHED-3317`。 |
| 平板（Play 版 2.0.0，Mika 操作） | **通過** | 在 HA 連線下對 Hermes bot 聊天，回 `HERMES-PHONE-6142`；核准卡顯示「允許一次／拒絕／本次工作階段一律允許／收起」，按「允許一次」後 bot 回 `DONE`，HA 上的測試資料夾確實被刪。測完切回 openmausbot.woowtech.io。 |

額度：整套真模型測試用掉 ChatGPT Plus 週額度約 2 個百分點（82% → 84%）。

## 資源

- 映像壓縮後 3,364 MB（rc.14 為 2,723 MB），升級要多下載約 662 MB；解開後約 9.0 GB。
- 一個 Hermes 對話時，外掛容器約 864 MB，其中 Hermes 相關程序約 524 MB（背景程式約 350 MB，閒置 10 分鐘自己結束）。
- `/data` 增加約 18 MB 的 `/data/.hermes` 與約 79 MB 的程式快取 `/data/.cache/hermes-pycache`；冷備份由 76.9 MB 變成約 113 MB。
- HA 主機第一次開 Hermes 對話約 18 秒（之後 8 秒，背景程式還在時 2.5 秒），所以查模型清單的時限放寬到 60 秒（`HERMES_ACP_MODELS_TIMEOUT_MS`，上游預設 15 秒）。

## 已知限制

- 上游 [#7384](https://github.com/milind-soni/OpenMausBot/issues/7384)（原 #7369）：Hermes 對話會反覆帶入約 2 萬 token 的設定，長對話會多耗額度。
- 模型帳號的額度由帳號自己負責；額度用完時 Hermes 會在對話裡顯示 HTTP 429 和重置時間。
- 官方 App 沒有 Hermes 的登入畫面，登入要在容器裡執行指令。
- 只有 amd64。
- 還沒測：用別的 bot 代替你執行登入指令、API 金鑰登入、Nous 或本機模型。
