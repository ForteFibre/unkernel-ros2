# unkernel-ros2

ROS 2 Lyrical Luth（arm64）を [unkernel](https://github.com/pithings/unkernel)（WebAssembly にコンパイルした Linux カーネル）の上で動かす実験です。
Node.js で動かすほか、ブラウザだけで動く Web ページとしても公開できます。

unkernel が配布しているディストロは Alpine と Debian だけです。
そこで、公式 Docker イメージ `ros:lyrical-ros-base`（arm64。中身は Ubuntu 26.04 のパッケージ）の rootfs を、unkernel のディストロイメージ（ラベル `kwroot`）に変換して使います。
ホストで arm64 のコードを動かす必要はありません（qemu binfmt は不要です）。

## 必要なもの

- Docker（イメージの pull と export、amd64 コンテナ内での `mke2fs` と `mkfs.erofs` の実行に使います）
- Node.js 24 以降（unkernel の `engines` の指定）。動作確認は Node.js 25.9.0 で行いました
- ブラウザでの確認には Google Chrome（`scripts/browser-test.mjs` が playwright-core から使います）

## 使い方

```sh
npm install
./build.sh                          # out/ros2-lyrical-arm64.{erofs,ext4} を作る（約 4 分）
scripts/run.sh                      # Node 上の対話シェル。Ctrl-] で終了。変更は out/data.img に残る
node scripts/smoke.mjs              # Node での動作確認（失敗すると exit 1）
npm run dev                         # http://localhost:5173/ でページを開く
node scripts/browser-test.mjs       # Chrome（headless）でページを確認する
```

`scripts/smoke.mjs` は、環境変数 `DISTRO`（イメージのファイルまたは http(s) の URL）と `DATA`（`none` ならデータディスクなし）で対象を切り替えられます。
`out/data.img` がまだなければ、`scripts/run.sh --timeout 60 --input '{8}poweroff\n'` を一度実行して作ってください。

## ビルドの流れ（`build.sh`）

1. `ros:lyrical-ros-base`（arm64）を `docker export` し、amd64 コンテナ内で unkernel 用の変更を加えます（`scripts/stage.sh`）。
2. できたイメージを unkernel 上で起動し、ゲスト内で `apt-get install` を実行して `BAKE_PKGS`（既定は `ros-lyrical-demo-nodes-cpp` と `ros-lyrical-demo-nodes-py`）を入れます。overlay の upper 層で変わったファイルを tar で取り出します（`scripts/bake.mjs`）。これは unkernel の Debian 用ビルドと同じ方式です。
3. 取り出した tar を合成して、2 つのイメージを作ります。
   - `.erofs`：zstd で圧縮した 274 MB。Web 用です。unkernel のカーネルは lz4 で圧縮した erofs を読めません。
   - `.ext4`：無圧縮の 1.4 GB。Node 用です。

## 確認できたこと（2026-12-03、unkernel 0.3.0-261202-b033dc7、1 CPU）

| 項目 | Node（メモリ 3 GiB） | Chrome 156（headless、メモリは SDK の自動設定） |
| --- | --- | --- |
| 起動から最初のプロンプトまで | 最初の `vm.exec` の完了まで約 7 秒（DHCP の待ちを含みます） | 4.5 秒（ローカルのサーバーから配信） |
| C++ talker → listener | 11/11 件を受信。発見範囲は既定の `SUBNET` でも `LOCALHOST` でも同じ | ボタンを押してから 8 秒で 5 件を受信 |
| `ros2 run` と `ros2 topic list --no-daemon` | `ros2 topic list` 単体で約 10 秒 | `/chatter` が表示されるまで 24.7 秒（うち `sleep 15`） |
| HTTP の Range 読み出し（起動、デモ、`ros2` を含むセッション全体） | 106 MB、231 リクエスト | 101 MB、216 リクエスト |

- ブラウザでは、cross-origin isolated なページ（カーネルは Web Worker で動きます）と、そうでないページ（インラインで動きます）の両方で確認しました。
- 本番ビルド（`vite build` → `vite preview`）で、別オリジンから CORS だけで配信したイメージを読めることも確認しました。R2 から配信するのと同じ構成です。
- 起動時のメッセージには `Welcome to Ubuntu 26.04.1 LTS` と表示されます（イメージ内の os-release による）。
- daemon 経由の初回の `ros2 topic list` では、まだ `/chatter` が表示されません。

試していないもの：service と action、ゲストの外との DDS 通信、複数 CPU、スマートフォン（メモリが 512 MiB になります）、実際のネットワーク越しの読み出し（遅延のある環境）。

## 公開（Cloudflare R2 と Pages）

`scripts/publish.sh` が、次の 3 つを 1 組の版としてそろえます。

- イメージ（キーにハッシュを含めて、上書きしない）
- パッケージ一覧と対応ソース（`scripts/manifest.mjs`、`scripts/sources.py`）
- ページ（`web/dist` を Cloudflare Pages に配置）

R2 のバケットには、ページのオリジンからの Range 付き GET を許す CORS 設定（`r2-cors.json`）が必要です。

ソースのミラーは約 1.05 GB（1405 ファイル）です。
現行のアーカイブから消えている 6 件（openssl、util-linux など）は、別途取得する必要があります。
ライセンスと商標の整理は [docs/licensing.md](docs/licensing.md) にあります。

## イメージに加えている変更

- `/usr/local/sbin/kw-init`：PID 1 です。unkernel の Debian 用 init から sysv-rc と box64 を取り除きました。`/dev/shm` が未マウントのときに tmpfs をマウントする処理も加えましたが、現行のベースはすでにマウントしているため、この処理は実際には動いていません。
- `poweroff` / `halt` / `reboot`、`/etc/sudoers.d/kw-user`、apt の設定 `90kw`、プロンプトの設定は、Debian 用のものをそのまま使います。
- `/etc/profile.d/ros2.sh`：ログインシェルで `/opt/ros/lyrical/setup.bash` を読み込みます。
- uid 1000 のユーザー `ubuntu` を `user` に改名します（unkernel の SDK とコンソールは `user` を既定のユーザーとして使います）。
- `/usr/lib/kw-distro`（`ubuntu`）、`/etc/hostname`、`/etc/hosts` を書き込みます。
- `BAKE_PKGS` を入れます。

SDK の `vm.exec()` はプロファイルを読みません。
ROS の環境が必要なコマンドは `bash -lc` で実行してください。

## ライセンス

`rootfs/` 以下のうち、unkernel の `guest/distro/debian/rootfs/` に由来するファイルは GPL-2.0-or-later です（各ファイルに SPDX ヘッダーがあります）。
配布物全体のライセンスについては [docs/licensing.md](docs/licensing.md) を見てください。
