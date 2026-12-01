# 構成

クチトルZero Communityは、静的Webアプリ、SupabaseのAuth／Data API／PostgreSQL、用途別Edge Functionsで構成します。Hosted版の課金、試用枠、クレジット、AI中継、利用量・原価計測には接続しません。

```mermaid
flowchart LR
  visitor[来店者] -->|QR回答| web[Community Web / PWA]
  owner[店舗担当者] -->|管理・承認| web
  web --> auth[Supabase Auth]
  web --> edge[Data API / Edge Functions]
  edge --> db[(PostgreSQL 17)]
  edge -->|店舗資格情報で必要時だけ接続| providers[AI / Instagram / DataForSEO]
  providers -->|必要最小限の応答| edge
```

## セキュリティ境界

- ブラウザへ渡すのはSupabase URL、publishable key、Turnstile site keyなどの公開設定だけです。
- `SUPABASE_SECRET_KEY`、version付きの `AI_CREDENTIALS_MASTER_KEY_V{n}`、Turnstile secret、OAuth client secretはEdge Functionsだけが参照します。書き込みに使うkey versionは `AI_CREDENTIALS_ACTIVE_KEY_VERSION` で指定します。
- 店舗のAIキーとDataForSEO認証情報は店舗IDに結び付け、AES-256-GCMで暗号化します。
- 資格情報の取得APIは `provider`、`model`、`status`、`keyLast4` だけを返し、秘密値は返しません。
- RLSとFunctionの店舗所属確認を両方通し、店舗間の参照を防ぎます。
- AI送信先、タイムアウト、入力・応答サイズを制限します。
- Community では、既存の認証情報を含めて Google ビジネス プロフィールの認証・同期・API への書き込みを停止します。他のサービスへの書き込みには、店舗での有効化、対象の操作を実行できる権限、その操作に対する確認が必要です。
- 順位計測のワーカーは店舗の許可とプロバイダーの利用上限を確認します。Google ビジネス プロフィールのインサイト同期ジョブは停止しています。

Communityは複数店舗を扱えます。plan、active-store上限、月次AI枠、残クレジット、クチトル側のAI利用量・原価記録は持ちません。短時間のrate limitとprovider保護用の運用上限は、課金判定ではなく安全策として扱います。

## Edge Functions

- `owner-api`: 店舗、アンケート、回答、BYOK接続を管理
- `public-interview`: 短命session tokenでQR回答を受け付け、設定済みBYOKで文案を生成
- `meo-api` は Instagram・DataForSEO の接続、手動の操作、自社データの診断を扱います。
- `meo-jobs` は店舗が許可した順位観測と地点別順位計測を実行します。
- `meo-workspace` は作業履歴と承認を記録します。
- `developer-api` は REST・CLI・MCP からの要求を検証し、許可された自社データ、下書き、レポート、提案を返します。

`owner-api/system-capabilities` は `edition: community`、`aiMode: byok`、対応providerと利用可能な外部接続を返します。providerはinterview、review、rewriteの3モデルIDがそろった場合だけ利用可能になります。全providerが未設定でも非AI APIは動作します。`owner-api/version` はCommunity のバージョン、Git SHA、このビルドが必要とする DB のスキーマ版を返します。どちらも秘密値や導入者固有の設定値を返しません。

AIキーがない場合はAI生成だけが利用不可です。QR回答は保存され、手動編集またはキー設定後の再生成ができます。

## 配布

Docker 版は Supabase の公式バンドルに Web アプリ、マイグレーション、6つの Functions を追加します。コンテナ内の `main` はリクエストを6つの Functions に振り分けます。Supabase Cloud ではマイグレーションと6つの Functions を個別に配備します。どちらも同じ Web アプリと API を使用します。架空のサンプルデータは評価環境で明示的に投入します。
