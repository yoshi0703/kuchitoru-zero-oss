# Changelog / 変更履歴

## v2.0.1 · 2026-12-01

Upgrading from v1.0.0 changes two defaults. Community suspends Google Business Profile OAuth, sync and publishing, including for existing connections. Docker now binds development ports to loopback. Use the HTTPS configuration for public service. Back up the database, keys and configuration, stop old workers and rehearse the upgrade before opening the new version to users. [Upgrade guide](docs/operations.en.md#updates) · [Google Business Profile policy](docs/gbp-policy.md)

v2.0.1 では、既存の接続を含めて Google ビジネス プロフィールの認証・同期・投稿が停止します。Docker の開発用ポートは同じホストからのみ接続できます。外部に公開する場合は HTTPS を使います。更新前にデータベース・鍵・設定をバックアップし、旧ワーカーを停止して、別の環境で更新手順を確認してください。[更新手順](docs/operations.md#更新)・[実装と検証の記録](https://github.com/yoshi0703/kuchitoru-zero-oss/pull/60)

- Added a versioned developer API, scoped credentials, a local MCP server, a CLI and six Agent Skills for first-party store data.
- Added a bilingual, offline demo, geographic rank grids with a cost preview, and dated Local SEO findings.
- Added signed delivery of eligible events, an n8n example, and store-level access checks before dispatch.
- Hardened dependency checks, self-hosted installation, credential rotation, backup restoration and container release verification.

### v2.0.0 tag

The release job stopped before publishing the v2.0.0 archive or promoting the container image. The tag remains available for reference. Install v2.0.1 for the changes above. Its release job waits for the web server, then verifies the build commit and the demo served by the signed image. [v2.0.0 release run](https://github.com/yoshi0703/kuchitoru-zero-oss/actions/runs/46562462310)

v2.0.0 の配布処理は、アーカイブを公開してコンテナの配布タグを更新する前に停止しました。このタグは記録として残しています。上記の機能は v2.0.1 で配布します。この版では Web サーバーが応答してから、署名済みイメージのビルド元とデモの内容を確認します。

## v1.0.0 · 2026-08-30

The first Community release includes store-specific QR surveys, response history and CSV or JSON export. The release page provides the source archive, checksums, container image digest, SBOM and signature bundle.

初版には、店舗別 QR アンケート、回答履歴、CSV・JSON の書き出しを収録しています。[v1.0.0 release / 配布物](https://github.com/yoshi0703/kuchitoru-zero-oss/releases/tag/v1.0.0)

## Updates / 更新手順

Before upgrading a self-hosted installation, read the operations and recovery guides for the release you will install.

自己ホスト環境を更新する前に、対象バージョンの運用・復旧手順を確認してください。[Operations](docs/operations.en.md) · [Recovery](docs/recovery.en.md) · [運用](docs/operations.md) · [復旧](docs/recovery.md)
