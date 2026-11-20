# 首次登入與手機配對方案研究

研究日期：2026-11-20。這是 HA add-on 的設計建議，尚未新增 email 設定或首次配對頁，也未實寄驗證碼。

已對照使用者指定的 [PaaS 登入與配對預覽](https://omnigent.woowtech.io/c/5945246d0d0a468fae32fb1105f574ec?file=work%2Fwoowtechbot-paas-20261119%2Fpreview%2Fwoowtechbot-pairing-preview.html&message=codex_01a1f814-ca20-7b82-a4ec-6a6e7512baab)（本機同檔 `work/woowtechbot-paas-20261119/preview/woowtechbot-pairing-preview.html`，2026-11-20 08:32）。此頁標示「設計示意・未連接服務」；其按鈕、取消與重產行為不能當成後端已完成的證據。

HA 版建議沿用該預覽的「管理設定／瀏覽器配對／手機配對」三畫面與文案，將 PaaS 工作區側欄改為 HA 外掛入口。首位 email 放 HA 設定分頁；互動按鈕、複製連結、倒數、取消和 QR 放 HA 管理員專用開通頁，無須重啟外掛才能取新碼。此頁須在尚未取得應用 session 時也能協助首次開通，因此不能只連到登入後的「手機與裝置」。PaaS 服務管理者的驗證不能直接搬來 HA，應換成經實機驗證的 HA 管理員授權。

瀏覽器入口保留「開啟並配對」「複製配對連結」「重新產生」「取消這次配對」；手機入口使用 App 專用 QR／deep link，兩者不能互換。重產與取消僅撤銷該次尚未使用的配對碼，不應登出已連接裝置。沒有寄信設定時仍可用管理頁配對，email 登入以明確狀態顯示尚未啟用。

## 建議的使用流程

在 HA 外掛設定提供「首位管理員 email」，首次啟動時建立管理員。使用者開啟 Web UI，按「傳送驗證碼」並收信登入；之後從「設定 → 手機與裝置」產生一次性配對碼或 QR code，連接其他瀏覽器及手機。輸入 email 本身不等於寄出驗證信。

寄件人與收件人分開：管理員 email 是收件者，寄件人依既有需求使用 woowtech Odoo prod 的寄件身分，透過 mailcow。HA 外掛不能搬用正式 SMTP 密碼。尚須建立獲授權的寄信接法並實測；不能在 SMTP 未配置時悄悄退回上游帳號服務代寄。

| 方式 | 適合用途 | 現況與取捨 |
|---|---|---|
| 首位管理員 email | 第一次登入，不用 SSH | HA 原生 schema 支援 email；需新增一次性初始化及寄信整合 |
| 管理頁「產生配對碼」 | 新增手機、瀏覽器或撤銷裝置 | 應用現有「手機與裝置」頁已支援；可補明顯入口、倒數與複製／QR 提示 |
| HA 管理員專用首次配對頁 | 沒有寄信服務時仍可開通 | 需新增真正的 HA 管理員身分驗證，不能僅依側邊欄可見或進得了 Ingress 判定 |
| 設定開關 → 重啟 → 到日誌取碼 | 緊急救援 | 重啟會中斷工作且日誌留下短效憑證，不建議作日常流程 |

HA 設定 schema 是靜態表單，沒有原生「按下就產生結果」的 action 欄位。適合把 email 放設定分頁，把按鈕放受保護的 Web UI，避免把一次性配對碼當永久設定保存。

## 必須保留的語意

- 若欄位叫「首位管理員」，只在尚無管理員時初始化。上游 `OMB_SIGNIN_EMAILS` 是持續覆寫整份管理員清單的設定，非一次性 seed；直接使用它應改標「管理員信箱（由 HA 設定管理）」，並說明應用內不能改。
- 上游 email code 為八位數、一次有效、十分鐘到期；配對碼是另一套裝置授權憑證。App 能否使用 email 登入尚未實機證實，不能把兩種流程視為完全相同。
- 原生手機配對 QR 必須使用手機可達的 LAN／VPN／HTTPS 獨立入口。HA Ingress 的臨時子路徑不適合作為手機的伺服器網址。
- 配對碼僅在授權頁顯示，不出現在普通日誌；已使用或到期後無效。介面應清楚說明管理員與一般使用者權限，並提供裝置撤銷。
- `panel_admin` 的可見性與 Ingress 使用者標頭不能跨版本一概視為完整管理員授權。若新增 HA bootstrap 頁，應驗證目標 Core／Supervisor 版本的實際授權行為，且獨立入口不得取得同樣能力。

## 證據與待驗

上游固定於 OpenMausBot v0.1.169／`b832de78c43c8d76e92d6f50fb1a8d33be364480`：`server/sign-in-env.ts`、`server/account-signin.ts`、`server/sign-in-mail.ts`、`server/sessions.ts`、`src/components/ServerPairingCard.tsx`、`src/components/settings/pages/PhonePage.tsx`。

HA 官方參考：[設定選項](https://contributors.home-assistant.io/apps/guides/options/)、[Ingress](https://contributors.home-assistant.io/apps/guides/ingress/)、[外掛設定參考](https://contributors.home-assistant.io/apps/reference/configuration/)。Core／Supervisor 主線與舊版的 Ingress 授權行為有差異，實作時應依目標版本測試。

新增流程至少需驗：全新資料第一次開通、重啟不覆寫已管理的帳號、非法／未列入 email、不重複寄送、實際收信與一次性驗證、錯碼／過期／重用、寄信不可用時明確提示、非管理員不可發管理員碼、原生手機掃碼及撤銷。既有配對與入口測試不替代這些新增功能驗收。
