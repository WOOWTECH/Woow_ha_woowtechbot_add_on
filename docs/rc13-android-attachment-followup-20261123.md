# rc.13 Android 附件四項追蹤（2026-11-23）

本篇接續 [原生附件驗收](rc13-android-attachment-acceptance.md)，專測上一輪留下的四項：原生 CSV 上傳、Excel 直接點附件開啟、手機 ZIP 解壓、清楚照片辨識。HA 外掛維持 **0.1.7-rc.13**（config digest `sha256:fac87f596cfcd981bbc462c7cc34d82af04c08c916e799b239396d57cb09aa48`），平板上的原生 App 維持 Google Play 版 `com.openmausbot.companion` 2.0.0；本輪沒有更換映像、App 或配對。實機操作透過使用者授權的 Mika，模型是真正的 Claude Haiku（`claude-haiku-5-5`），沒有 mock。

[機器可讀證據](validation/installed-ha-rc13-attachments-r4-20261123.json)記錄 HA 交付、平板操作、HA 端交叉核對、上游修正測試與清理。實機測試時間為台北時間 10:44–11:22。

## 結果

| 項目 | 結果 | 證據 |
| --- | --- | --- |
| Excel 直接點附件開啟 | **通過** | 點 `r4-ledger.xlsx` 附件卡後出現 Android「開啟方式」，選項為「編輯器」（`org.billthefarmer.editor`）與「試算表」（Google Sheets）。選試算表並按「僅限一次」，預設開啟方式未變更。工作表 Ledger 的 A1:D5、F1:F2 逐格相符，包括事先沒有告知的隨機測試碼。上一輪看到文字編輯器並被要求「所有檔案存取權」，與選擇器中的「編輯器」行為一致，不是 App 的開啟關聯錯誤。 |
| 手機 ZIP 解壓 | **通過** | 從附件卡長按 → 分享 → Save on device，存到本輪專用資料夾。Files by Google 內建「解壓縮」可用，會解到 `r4-bundle/r4-bundle-300096c9/` 子資料夾（Files 不能選目的地，原 ZIP 保留）。README 52 bytes、CSV 164 bytes，SHA-256 與 HA 原檔相同，CSV 三列隨機碼盲核對相符。Files 沒有內建 CSV 檢視器，CSV 內容改用唯讀指令讀出。 |
| 原生 CSV 上傳 | **仍未通過，已定位原因** | 已安裝的 2.0.0 從系統選檔器（`com.google.android.documentsui`）選 `r4-input.csv`，顯示 `r4-input.csv isn't a supported attachment. Try an image, PDF, text, Word, Excel, PowerPoint, audio, video or archive file.`。同資料夾內容完全相同（同一個 SHA-256）的 `r4-input.txt` 則被接受：HA 收到 164 bytes、雜湊相同，模型讀出 3 列，逐列 110／178／42，總和 330。這證明是 App 依檔案類型拒收，不是內容或伺服器的問題。修正已送上游，見下節。App 更新前，CSV 可以改成 .txt 或壓成 ZIP 再上傳。 |
| 清楚照片辨識 | **未完成：拍攝場景限制** | App 內「Take photo」正常開啟 Google 相機，沒有出現權限視窗。但兩個鏡頭的畫面都有人物，之後後鏡頭貼近布面、無法對焦。依隱私規則沒有附加、沒有送出。DCIM／Pictures 在測試時段沒有新檔案。需要把平板鏡頭對準光線充足、沒有人的普通場景後補測。 |

## CSV 修正（上游 PR）

- PR：[milind-soni/OpenMausBot#7084](https://github.com/milind-soni/OpenMausBot/pull/7084)，草稿，base 為 `android-release/v1.5.0`，head 為 `3c61eb0cd98bae79900f8537d1b2c65deca27b37`。公開的 Android 原始碼只到 1.5.0，Play 版 2.0.0 的原始碼沒有公開，所以這個修正無法直接套到已安裝的 App，要等上游發版。
- 修正內容：把 Android 文件提供者回報的 `text/comma-separated-values` 正規化成 `text/csv`，涵蓋選檔、分享、附件檢查與 HTTP 上傳。HTML、執行檔與其他不支援的格式仍會拒絕。
- 外部建置機的驗證結果：
  - 獨立 core（Gradle 8.14.3 容器）：原版跑兩項新測試都失敗，候選 79 項全過。
  - App 單元測試（Android SDK 37、Gradle wrapper 9.5.0）：針對性 18/18；完整 **970/970**，0 跳過。
  - 用上游原設定跑完整 core，606 項中 605 項通過。唯一失敗的 `ConnectionTest.zonedIpv6UsesScopedAddressOnTheRealOkHttpConnectPath` 在未修改的原版同樣失敗，原因是建置容器只有 `lo` 的 IPv6，與本修正無關。
  - `:app:assemblePreview` 成功，另裝版 APK 39,151,036 bytes，SHA-256 `8cf8b1f77330c2eadbda35f81b751a48e4267ba7f5a24f748c31afee73a707d6`；沒有安裝到平板。
- 上游 CI 狀態為 `action_required`，要等維護者核准才會執行，不能算 CI 通過。

## 清理

- 平板：核對本輪 5 個檔案的名稱、大小與 SHA-256 後，刪除專用資料夾；未送的草稿已清；App 已切回測試前選用的連線並顯示 Connected；沒有新增或刪除配對。
- HA：兩個測試 bot 與帶 `.owner` 標記的素材目錄已刪除，追蹤的 5 個附件副本全部由應用 GC 回收。測後快照為 bot 1、session 3、app 0；外掛版本、設定雜湊、映像與三個 CF 外掛都與測前相同，外掛 healthy、沒有 OOM、RestartCount 為 0。

## 觀察

- 平板的已保存連線中有兩個都顯示「woowtechbot」，其中一個狀態是「需要配對」（伺服器端已取消這台裝置）。測試時曾誤點到它，但沒有輸入配對碼，也沒有變更；是否移除由使用者決定。
- Mika 遠端解鎖目前為 `attempt_blocked`：先前一次解鎖失敗後就會鎖住，要在平板上重新設定才會恢復。本輪是在平板已解鎖的狀態下操作。

本輪仍未標成完整商用驗收：清楚照片辨識待補測；已安裝 2.0.0 的 CSV 拒收要等上游 App 更新。
