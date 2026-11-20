# llm-gw 同容器整合草案

本目錄是獨立 build context，不修改既有 `addon/`。從含既有工具鏈的映像建置：`docker build --build-arg OSS_BASE=<既有映像> -t <新標籤> llm-work`。目前 HA 現行外掛 0.1.4 已包含此閘道，預設停用；後續整合候選與驗收進度以 `../HANDOFF.md` 及 `../ACCEPTANCE.md` 為準。

選項預設關閉：`llm_gw_enabled: false` 維持原啟動流程；啟用時設定 `llm_gw_upstream` 為 OpenAI 相容上游的 HTTP(S) 基礎網址，例如 `https://example.invalid`，`llm_gw_max_tokens` 預設 32000。上游網址不可含帳密、查詢或片段；不要在選項中放 API key。閘道將收到的路徑附加至上游路徑，因此上游填 origin 時，模型端點請填 `http://127.0.0.1:8092/v1`；若上游已包含 `/v1`，模型端點應填 `http://127.0.0.1:8092`，避免重複。依模型實際上限調整數值。

啟用後仍需透過 OpenMausBot 的模型供應商設定明確選用此本機端點，API key 沿用該供應商既有設定；不自動修改現有供應商或憑證。其他供應商可直接使用原端點作為繞過。閘道僅綁定容器 IPv4 loopback，不對外開埠；上游不可指向本閘道。轉送時使用 hop 標記拒絕經多個閘道繞回，DNS 每次建立連線時檢查本機同埠位址。上游應為可信服務；此標記不是認證機制。上游若以非本機別名、NAT 或其他代理間接繞回，標記會在保留標記的情況下阻止循環；不保留標記的外部轉送無法完全偵測。

參考閘道對 JSON chat completions 缺少兩種限制時加入 `max_tokens`，對 responses 缺少限制時加入 `max_output_tokens`；已有值的 body 保持原樣。串流、授權標頭和上游狀態會轉送，客戶端中斷會取消上游。日誌不記錄標頭或 body；會記錄路徑及模型名稱，勿將敏感資料放在路徑。gateway 異常退出時監督程序會結束應用，交由容器管理者重啟。

本機驗證：`node --test llm-work/test-gateway.mjs`、`node llm-work/test-proxy.cjs`。這兩項使用合成資料與本機假服務。HA 隔離實例另完成真實模型長文字、長工具參數、應用對話與瀏覽器工具；直接經閘道辨識圖片已測，圖片經完整應用對話的驗收仍未完成，詳見 `../ACCEPTANCE.md`。
