# aarch64 精簡版（Raspberry Pi 等 arm64 主機）

**狀態（2026-12-07）：候選。尚未發布。** 已在一台 Raspberry Pi 5（HAOS）上驗證啟動、安全邊界、Supervisor 安裝、重啟與備份；尚未驗證真模型對話與 HA 側邊欄畫面。這份文件記錄做了什麼、少了什麼、哪些事實已查證、哪些沒有。

## 這是什麼

外掛原本只有 amd64 映像，Raspberry Pi 5 等 arm64 主機的 HA 無法安裝。這個候選讓同一個外掛清單同時宣告 `arch: [amd64, aarch64]`：

| | amd64（原本） | aarch64（本候選） |
| --- | --- | --- |
| 映像 | `ghcr.io/woowtech/amd64-woowtechbot` | `ghcr.io/woowtech/aarch64-woowtechbot` |
| 建置檔 | `Dockerfile` | `Dockerfile.aarch64` |
| 伺服器、介面、瀏覽器、Claude Code／Codex | 有 | 有（上游 arm64 映像；瀏覽器用 Debian Chromium） |
| 外掛層（配對、Ingress、發布網址、MCP 閘道、手機推播等） | 有 | 有，兩個 Dockerfile 的外掛層由 `scripts/test-dockerfile-parity.py` 保持一致 |
| 文件／資料工具層（PDF／Office 讀寫、OCR、文件與影片產生、espeak-ng） | 有 | **沒有** |

## 為什麼不含工具層

工具層是一包經過審核的離線素材（`toolchain/`）：conda 鎖定檔平台是 `linux-64`、pip 鎖定檔全是 `x86_64` wheel、LibreOffice 套件與語音套件的路徑都是 x86。要做 aarch64 版必須重新蒐集並審核一整包 aarch64 素材，工程量大，也會讓映像再增加數 GB，而 4 GB 的 Pi 放不下。第一版因此刻意不帶；之後是否補，另外決定。

**實測確認，aarch64 映像裡沒有 `python3`、`pdftotext`、`soffice`／`libreoffice`、`ffmpeg`、`tesseract`、`espeak-ng`，也沒有 `/opt/omb-tools`、`/opt/woowtechbot`**（只有 `node`、`git`、`curl` 與 Noto 字型）。所以與文件相關的修補（0011–0013 的 `document_read`、0023／0032 的 `generate_file` 等）在這個版本上找不到它們的 Python 與 PDF 工具：PDF／Office 的讀取、文件／簡報／影片的產生、OCR、語音旁白都不能用。這些功能找不到工具時各自如何回報，**還沒有檢查，也沒有在這個映像上實測**，驗收前不要對使用者承諾；純文字類附件（0013）是否仍可讀同樣沒測。

## 建置與驗證

```
OMB_ARCH=aarch64 bash scripts/build.sh                        # 在 arm64 主機上建置（QEMU 可行但很慢）
OMB_ARCH=aarch64 bash scripts/verify-image.sh woowtechbot-candidate:<版本>-aarch64
```

`OMB_ARCH=aarch64` 會：用 `--platform linux/arm64` 建上游 `oss-server`，直接把它當 `Dockerfile.aarch64` 的底，不建工具映像、不檢查 `toolchain/vendor`；驗證時略過工具層測試與文件產生測試，其餘（健康檢查、配對與登出、公開邊界與 Ingress 邊界、受管 MCP 閘道、`claude`／`codex` 版本）照舊。小記憶體主機可用 `OMB_VERIFY_MEMORY=1500m` 調低容器上限。預設（amd64）的指令順序與修改前完全相同（用記錄 docker 呼叫的替身比對過：`build.sh` 8 個呼叫、`verify-image.sh` 13 個呼叫逐行一致）。

`.github/workflows/aarch64-lite.yml` 只能手動啟動（GitHub 的 arm64 執行器在私有倉庫要計費），只建置與驗證，不發布。**這個流程和 `scripts/build.sh` 的 aarch64 路徑從未在真正的 arm64 建置機上跑過**（只用替身驗過指令順序）；實機驗證用的是下面「Pi 5 實測」說明的等效做法。

## 已查證的事實

- 上游 OpenMausBot 官方支援 arm64：其 Dockerfile 註明 `--platform linux/arm64`（Raspberry Pi 4/5），CI 有 `arm64 image + boot smoke`（原生 ARM 機；驗伺服器、介面、DuckDB、機器人用的 Chromium）。
- 釘住的上游版本 `b832de78…` 的 Docker 映像流程跑了兩次（run 44154184036、44167018519），arm64 煙霧測試與發布都成功；上游映像同時發 amd64（壓縮 508 MB）與 arm64（壓縮 530 MB，arm64 摘要 `sha256:4eb194a0…`）。
- 釘住的 `node:24-bookworm-slim` 摘要是多架構索引，含 linux/arm64。
- Claude Code 2.1.327 與 Codex 0.170.0 的 npm 套件都宣告 linux-arm64 版本。
- 上游文件：arm64 可跑伺服器，**不支援自架的 Team 伺服器**。

## Pi 5 實測（2026-12-07）

機器：Raspberry Pi 5 Model B、4 GB、HAOS 核心 6.12.75（4K 頁，`CONFIG_ARM64_VA_BITS_39=y`，使用者位址空間 512 GiB）、Supervisor 2026.12.0、Docker 29.3.1；HA 與其他 10 個容器照常執行。

映像是等效組裝的，不是 CI 建的：上游 arm64 映像（摘要同上）＋在 x86 主機用 Node 24.22.1／pnpm 10.33.0 照上游 `build` 階段編出的 `dist`、`dist-server`、`skills`（上游說明這一段與 CPU 無關；`dist-server` 與正式 rc.31 的 1856 個檔案中 1850 個逐位元相同，其餘 6 個差異來自建置路徑標籤與壓縮排版，與先前比對 rc.32 時的觀察相同，未逐項再解釋）＋ENGINES 兩個 CLI（在 Pi 上用 npm 安裝）＋**未修改的 `Dockerfile.aarch64`**。

| 項目 | 結果 |
| --- | --- |
| 上游 arm64 映像在該核心啟動 | 5 秒內健康；介面、DuckDB 原生樹、機器人瀏覽器（Chromium 156）都正常 |
| Claude Code 2.1.327（Bun 單檔）、Codex 0.170.0 | `--version` 都成功執行（Antigravity 的 tcmalloc 問題沒有出現在這些程式上） |
| `verify-image.sh` 的執行期斷言 | 全過：配對與登出、公開邊界 403、Ingress 邊界 403、兩個受管 MCP 閘道 8093／8094、`edition=oss`、`claude`／`codex` 版本。因 SSH 外掛容器與 Docker 主機的檔案系統不同，無法用 bind mount 傳 `options.json`，改用 volume；斷言程式碼是從倉庫腳本原樣取出的 |
| Supervisor 安裝（預建映像路徑）、啟動 | 成功；Docker healthcheck `healthy`；網路 `hassio`、AppArmor `docker-default`、非特權；沒有 AppArmor 拒絕、OOM 或 segfault 的核心訊息 |
| 重啟 | 11 秒後恢復健康，`/data` 內容保留 |
| 冷備份（只含此外掛） | 7 秒完成、2.86 MB，外掛啟動後恢復健康；預建映像不進備份，還原時會重新拉映像 |
| 卸載與清除 | 外掛、容器、映像、volume 都移除，磁碟與容器數回到測前 |
| 記憶體 | 閒置約 183–442 MiB（剛啟動較高）；開一個機器人瀏覽器分頁約多 195 MiB（389 MiB）；測試時主機仍有約 2.5 GB 可用 |
| 磁碟 | 解壓後映像約 3.2 GB（上游底層 1.9 GB＋引擎與修補 /app）；下載約 0.9 GB |

在這台 Pi 上 Supervisor 自己的本機建置走不通（它的 `docker build` 在 Supervisor 容器的網路裡解析不到 ghcr.io，且一律強制向登錄服務查底層映像），所以本機外掛安裝改走「預建映像」路徑：在 Pi 上開一個只綁 127.0.0.1 的臨時 registry，把候選推進去，外掛設定用 `image: localhost:5000/…`。這也是使用者實際安裝的路徑（從登錄服務拉預建映像）。

## 沒有驗證的事（驗收前不得對外宣稱可用）

1. **真模型對話。** 沒有登入 Claude／Codex，所以沒有送過任何一則對話；CLI 只驗到能啟動。
2. **HA 側邊欄的 Ingress 畫面與瀏覽器配對頁。** 需要 HA 網頁登入；只驗了 Ingress 邊界對非 Supervisor 來源回 403。
3. **多個對話同時進行的記憶體。** 先前在 x86 量到每個對話的引擎約 250–700 MB；arm64 上只量了瀏覽器分頁與閒置。該 Pi 只有 4 GB，建議 8 GB 以上。
4. 還原、升級（rc 版本之間）、手機 App 連線、發布網址（`public_url`）。
5. 沒有工具層時文件相關修補的實際表現（見上）。
6. CI 工作流程、`scripts/build.sh` 的 aarch64 路徑、GHCR 發布與商店流程。

Google Antigravity 不在這個版本內（已決定 HA 外掛不加）。

## 驗收清單

- [x] 在 Pi 5 的 HAOS 上由 Supervisor 安裝、啟動、重啟、冷備份、卸載。
- [x] 執行期斷言（配對、邊界、MCP 閘道、引擎版本）在 Pi 上通過。
- [ ] 在 arm64 建置機上用 `scripts/build.sh` 建出映像（需要同意使用 CI 或提供 arm64 主機）。
- [ ] 真模型回覆一輪（Claude／Codex 擇一登入），確認引擎在該核心上可用。
- [ ] HA 側邊欄 Ingress 與配對頁在 Pi 上開啟正常。
- [ ] 記錄 4 GB 與 8 GB 兩種 Pi 的同時對話數。
- [ ] 決定是否補 aarch64 工具層，以及發布與商店流程（另案）。
