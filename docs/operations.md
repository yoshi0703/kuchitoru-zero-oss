# 運用

自己ホスト環境では、導入者が更新、バックアップ、監視、外部API契約を管理します。以下は最小限の運用基準です。

## バックアップ

- PostgreSQL: 毎日 `pg_dump --format=custom` を取得し、DBホストとは別の暗号化ストレージへ保存する。
- 設定: Secretの値ではなく、必要なSecret名、DNS、callback URL、Release tag、Supabase bundle tagを記録する。
- 保持期間と復旧時点は、店舗の運用要件に合わせて決める。
- 少なくともReleaseごとに、別DBへの復元テストを行う。

v1.0.0はSupabase Storageをアプリデータに使いません。将来有効にした場合は、PostgreSQLとは別にobject backupを追加してください。バックアップ、DB URL、secret keyをリポジトリへ入れないでください。

## 更新

1. Release notesとMigrationを読む。
2. DBと設定をバックアップする。
3. stagingへ新しいtagを配備する。
4. アカウント作成、複数店舗、QR回答、BYOK保存・生成、MEO画面、権限分離、キー削除を確認する。
5. 店舗の接続状態で Google ビジネス プロフィールが無効になっており、認証・同期・投稿を開始できないことを確認する。他の外部サービスへの書き込みも更新試験中は停止する。
6. 検証後に対象の Community 環境を更新する。認証後の `owner-api/version` が返すバージョンと Git SHA を照合し、DB に適用したマイグレーションを履歴表で確認する。

### v1.0.0 の Docker 環境から更新する

1. 旧版のバックアップを別の DB に復元して更新を試します。本番の更新では同じ Compose プロジェクト名、PostgreSQL ボリューム、Supabase バンドル、暗号化鍵を引き継ぎます。`deploy/self-hosted/supabase/` を保管してください。新規に初期化すると鍵が変わります。
2. 外部からの受付を止めます。旧 Functions、定期ジョブ、outbox ワーカーの処理が終了したことを確認し、DB と Auth は起動したままにします。外部公開する場合は[HTTPS の設定](self-hosting.md)を準備してください。Docker Engine 28 以上が必要です。
3. 既存の設置先で v2.0.1 のソースに切り替えます。バンドルの既存 `.env` にある `COMMUNITY_WEB_IMAGE` を `ghcr.io/yoshi0703/kuchitoru-zero-oss:v2.0.1` に更新します。`bootstrap` は既存の設定を引き継ぎます。通常の `up` では設置したソースから Web イメージをビルドします。
4. 起動中の DB に `./scripts/self-host.sh --https migrate` を実行します。ループバックで検証する場合は `--dev` を使います。`select version from supabase_migrations.schema_migrations order by version;` の結果を `supabase/migrations/` のファイル名と照合します。v2.0.1 は `20261201133000` までの33件です。v1.0.0 の初版を導入済みなら最初の1件は適用済みです。失敗した場合は外部からの受付を停止したまま原因を確認してください。
5. 同じモード、同じプロジェクト名で新版を起動します。店舗へのログイン、回答履歴とCSV出力、新規QR回答、認証が必要なAPI、Google ビジネス プロフィールの停止を確かめてから受付を再開します。旧回答が店舗の履歴に残り、開発者APIの分析に入るのは明示的な共有同意のある回答だけであることも確認します。確認が終わるまで更新前のバックアップを保管してください。

### 更新前のバックアップからの復元を試す

必要なクラスターロールを用意した隔離PostgreSQL環境で、更新前のカスタム形式アーカイブを別の空DBへ `pg_restore --exit-on-error --single-transaction` で復元します。v1.0.0 のマイグレーション履歴が `20260829000000` の1件であることと、想定した店舗・回答が揃っていることを確認します。旧アプリの検証には保管した v1.0.0 の配布物と対応する設定を使います。v2.0.1 で受付を再開した後、旧版アーカイブから戻せるのは更新前の時点までです。再開後の書き込みを保持するには、[障害対応](#障害対応)の前方修正マイグレーションに従います。

PostgreSQL 17 の使い捨て試験では、合成データと専用のUnixソケットを使用します。更新前に v1.0.0 のバックアップを実際に取得し、復元先で更新・再試行・再実行を確認してから、旧版と新版のアーカイブをそれぞれ別のDBへ復元します。PostgreSQL 17 の実行ファイルを `PATH` に置き、非rootで `scripts/test-disaster-recovery.sh --disposable` を実行するか、[復元ワークフロー](../.github/workflows/recovery.yml)のネットワークなしコンテナを使います。

#### 稼働系を維持したまま旧版Composeを復元する

稼働系と別で、他のSupabaseコンテナが動いていないDocker daemonを使います。v1.0.0のBundleは固定コンテナ名を使うため、プロジェクト名だけを変えても同じdaemonでは競合します。復元ホスト上にv1.0.0のGitチェックアウトと同版指定の公式Supabase bundleを用意します。[v1.0.0のセルフホスト手順](https://github.com/yoshi0703/kuchitoru-zero-oss/blob/6616b0ac29a92a39b552cc59d64b5daa344839d4/docs/self-hosting.md)保存したv1の設定と暗号化鍵を復元用のコピーへ引き継ぎ、`COMMUNITY_WEB_IMAGE` には旧Webイメージを指定します。`SITE_URL`、`SUPABASE_PUBLIC_URL`、`API_EXTERNAL_URL` と認証リダイレクトを復元先の非公開URLに合わせます。初回起動前に公開経路と外部連携先から隔離し、スケジューラーやワーカーも接続しないでください。

更新前の信頼できる `postgres` のカスタム形式アーカイブは、読み取り専用の元本として安全に保管し、復元にはコピーを使います。復元ホスト上でv1.0.0チェックアウトのルートからBashで実行します。`archive` はコピーの絶対パス、`restore_context` は復元daemonのDockerコンテキスト、`active_daemon_id` は稼働系の `docker info --format '{{.ID}}'` が返すIDです。

Authを先に起動し、旧版サービスを一度立ち上げて `supabase_realtime_admin` などを初期化します。独自ロールがある場合は、アーカイブを読み込む前に保管した定義から復元先に用意します。新規ボリュームの初期化用DBを改名して残し、`--create` で元のDB名・所有者・設定・権限を復元します。この手順では `--create` と併用できない `--single-transaction` を指定しません。

```bash
set -euo pipefail
: "${archive:?}" "${restore_context:?}" "${active_daemon_id:?}"
test -r "$archive"
test "$(docker --context "$restore_context" info --format '{{.ID}}')" != "$active_daemon_id"
project=community-v1-restore
volume="${project}_community-db-data"
cd deploy/self-hosted/supabase
export COMMUNITY_BUILD_SHA=$(git rev-parse HEAD)
test "$COMMUNITY_BUILD_SHA" = 6616b0ac29a92a39b552cc59d64b5daa344839d4
compose() {
  docker --context "$restore_context" compose --project-name "$project" \
    --env-file .env -f docker-compose.yml -f ../community.compose.yml "$@"
}
test -z "$(compose ps --all --quiet)"
test -z "$(docker --context "$restore_context" volume ls --quiet --filter "name=^${project}_")"
compose config --quiet
compose up -d --wait auth
test "$(docker --context "$restore_context" inspect --format \
  '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' \
  "$(compose ps --quiet db)")" = "$volume"
compose up -d --wait --build
test "$(compose exec -T db psql -XwAt -v ON_ERROR_STOP=1 -U supabase_admin -d template1 \
  -c "SELECT count(*) FROM pg_roles WHERE rolname = 'supabase_realtime_admin'")" = 1
compose exec -T db pg_restore --list < "$archive" | grep -xE ';[[:space:]]*dbname: postgres'
running=$(compose ps --services --status running)
mapfile -t readers < <(printf '%s\n' "$running" | grep -vx db)
test "${#readers[@]}" -gt 0
compose stop "${readers[@]}"
compose exec -T db psql -Xw -v ON_ERROR_STOP=1 -U supabase_admin -d template1 \
  -c 'ALTER DATABASE postgres WITH ALLOW_CONNECTIONS false' \
  -c 'ALTER DATABASE postgres RENAME TO community_bootstrap_v1'
compose exec -T db pg_restore -w --exit-on-error --create \
  -U supabase_admin -d template1 < "$archive"
test "$(compose exec -T db psql -XwAt -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -c 'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version')" = 20260829000000
compose exec -T db psql -Xw -v ON_ERROR_STOP=1 -U supabase_admin -d template1 \
  -c "SELECT datdba::regrole AS owner, has_database_privilege('postgres', datname, 'CREATE') AS migration_can_create FROM pg_database WHERE datname = 'postgres'"
```

表示されたDB所有者と `postgres` の `CREATE` 権限を更新前の記録と照合します。失敗した場合は復元先アプリを再起動せず、原因を解消して新しい空の復元先で最初から試します。照合後に `compose up -d --wait --build` でWeb・ゲートウェイ・Functionsを含む旧版サービスを起動し、旧版のビルドとマイグレーション履歴を再確認します。店舗・回答件数と履歴CSVを照合し、既存の管理者でログインして許可された店舗にアクセスできることと、権限のないアカウントからはアクセスできないことを確認します。最後に `compose down` で復元系を停止できます。

#138では別ボリュームで旧版サービスを初期化し、DB所有者と権限を照合してから、Webとログイン、回答履歴、店舗間の分離を確認しました。[成功ジョブ](https://github.com/yoshi0703/kuchitoru-zero-oss/actions/runs/46661003965/job/142690200357)

Docker版のSupabase bundleは自動更新しません。Community Releaseが指定するbundle tagだけを使い、Supabaseの[更新手順](https://supabase.com/docs/guides/self-hosting/updating)を確認してから更新します。

outbox ワーカーを運用している場合は、Migration の適用や新しい配布版の起動の前に、[outbox の更新手順](first-party-outbox.ja.md#既存の-outbox-を更新する)に従ってください。

## 監視

- Web `/_deployment.json` の到達性と、`buildSha`、`releaseChannel`、Supabase URL
- Webトップページの到達性
- Supabase gateway、Auth、Functions、PostgreSQLのhealth
- 5xx率とFunction timeout
- Migration失敗、ジョブ失敗、確認済み外部操作の結果
- ディスク容量、DB接続数、バックアップの最終成功日時

リクエスト本文、Authorization header、APIキーはログへ記録しません。店舗IDや相関IDにも保存期間を設定します。Communityはクチトル側の月次AI使用量やprovider原価を記録しません。providerの請求・上限は導入者自身の管理画面で監視してください。

`supabase/seed.sql` は架空データを使う評価専用です。本番、staging、復旧先では実行しません。通常の起動、更新、Migration、DB resetにも組み込まないでください。

## AIの1日の利用上限

店舗オーナーは、店舗の **AI接続** で、口コミ文の作成・書き直し・APIキーの確認に共通の上限を設定できます。空欄なら上限はなく、0を設定すると新しい呼び出しが止まります。集計は毎日 00:00 UTC（日本時間の午前9時）に切り替わります。画面には受け付けた件数、失敗、結果未確定の件数と、プロバイダーが報告したトークン数が表示されます。

呼び出しを受け付けると1回分を使い、失敗や結果未確定の場合もその回数は戻りません。応答が途切れても、プロバイダー側で課金されることがあります。通信が途切れた場合、タイムアウトした場合、プロバイダーがサーバーエラーを返した場合は、自動で再送しません。上限が未設定でも同じです。混雑のために拒否された場合は、案内された時間を空けてから再実行してください。再実行には新たに1回分を使います。実際の請求額はプロバイダーの管理画面で確認してください。

## 障害対応

1. 外部書き込みに影響する場合は、店舗の外部書き込み設定を無効にする。
2. version、発生時刻、対象店舗、相関ID、外部provider状態を記録する。
3. WebとFunctionsは直前のReleaseへ戻す。
4. DBは破壊的に戻さず、前方修正Migrationを追加する。
5. 店舗間参照や秘密漏えいの疑いがある場合は、影響範囲を確定して該当資格情報をローテーションする。
6. 復旧後に同じ経路を再確認し、原因と再発防止を記録する。

## Secretの変更

`AI_CREDENTIALS_MASTER_KEY_V1` を失うと、そのkey versionで暗号化した資格情報を復号できません。ローテーションは次の順で行います。

1. 32 byte standard Base64の `AI_CREDENTIALS_MASTER_KEY_V2` を追加する。
2. V1を残したまま `AI_CREDENTIALS_ACTIVE_KEY_VERSION=2` に変更する。
3. 新規保存と既存資格情報の読取をstagingで確認する。
4. 既存資格情報をV2へ再暗号化する手順を別途用意して検証する。
5. V1で暗号化された行がなくなったことを確認してからV1を削除する。

値の上書きだけでローテーションしないでください。`SESSION_TOKEN_DERIVATION_KEY` の変更は既存の公開session tokenを失効させます。Turnstileはsite keyとsecret keyを同じWidgetの組み合わせで更新します。
