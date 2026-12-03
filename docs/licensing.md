# 公開時のライセンスと商標

Web ページでの公開（ページ本体と R2 に置くイメージ）にあたって、満たすべき義務と残っている判断を整理します。
**これは法的助言ではありません。**
「要確認」の項目は、権利者または弁護士に確認してください。

調査は 2026-12-03 に行いました。
一次資料は本文中にリンクしています。
調査の一部はサブエージェントに任せました。
そのうち、unkernel の THIRD-PARTY.md、README の License 節、カーネルのバージョンは、自分で原典を読み直して確認しています。

## 配布するもの

| 配布物 | 置き場所 | 中身 |
| --- | --- | --- |
| ページ（`web/dist`、約 16 MB） | ページのホスト | 自作の HTML/JS（ライセンスは未定）、xterm.js（MIT）、unkernel の SDK（MIT）、`unkernel.wasm`（Linux 7.3.4 と BusyBox 1.37.0 は GPL-2.0、unkernel 独自の部分は GPL-2.0-or-later）、`virgl.wasm`（GPL-2.0-or-later。virglrenderer など MIT の部品を含む）、`kwvk-naga.wasm` |
| ルートファイルシステムのイメージ（erofs、274 MB） | R2 | `ros:lyrical-ros-base`（arm64）の中身 609 パッケージに demo_nodes_cpp/py を追加し、init などを変更したもの |

## 義務と対応

| 対象 | 根拠 | 対応 |
| --- | --- | --- |
| `unkernel.wasm`、`virgl.wasm` | GPL-2.0 の §3。npm パッケージにはソースの書面による申し出が同梱されていないため、§3(c) は使えません。カーネルは「kernel.org の安定版タグに unkernel のパッチ（`kernel/patches/linux`）を当てたもの」です（[THIRD-PARTY.md](https://github.com/pithings/unkernel/blob/v0.3.0-261202-b033dc7/THIRD-PARTY.md)）。 | 次のソースを、配布物と同じ R2 に置きます。<br>・unkernel のタグ `v0.3.0-261202-b033dc7` のソース一式<br>・Linux 7.3.4 の tarball<br>・BusyBox のソース（Alpine の `busybox-static` の版）<br>・virglrenderer 1.3.0 のソース<br>あわせて `LICENSE`、`LICENSE-MIT`、`THIRD-PARTY.md` をページからたどれるようにします。 |
| イメージ内の GPL/LGPL パッケージ | GPL-2.0 の §3。ネットワークで配布する場合は「同じ場所から」ソースを入手できるようにします。GPL-2.0-only のパッケージも入っています（git、uncrustify_vendor など）。Ubuntu と ROS のアーカイブからは、古い版がいずれ消えます。 | 最終イメージの `dpkg-query` の結果からパッケージ一覧を作ります（パッケージ名、版、ソースパッケージ名、ソースの版）。<br>そのうえで、ソースパッケージ一式を R2 にミラーします。全部をミラーするか、GPL/LGPL のものだけにするかは容量を見て決めます。 |
| ROS 2 のパッケージ | 大半は Apache-2.0 で、残りは BSD と MIT です。Apache-2.0 の §4 は、ライセンス本文と NOTICE の保持を求めています。 | イメージ内の `/usr/share/doc/*/copyright` と `/opt/ros/lyrical/share/*/` を消さずに残します。<br>その場所をページに書きます。 |
| 自分で改変した GPL のファイル（`rootfs/usr/local/sbin/kw-init` など） | GPL-2.0 の §2(a) は、改変した旨と日付の表示を求めています。 | ヘッダーに改変日を書きます（済）。<br>リポジトリを公開するか、ソースの tar を R2 に置きます。 |
| Canonical の商標 | [IP ポリシー](https://canonical.com/legal/intellectual-property-policy)は、改変していない Ubuntu の再配布を許しています。改変版を Ubuntu の商標と結びつけて配布するには承認が要り、そうでなければ商標を除去する必要があります。OSS ライセンス上の権利には影響しない、とも明記されています。 | ページタイトル、ファイル名、URL に「Ubuntu」を使いません（対応済：`ros2-lyrical-arm64.erofs`）。<br>非提携である旨の表示をページに置きます（済）。<br>**要確認**：イメージ内の os-release（`Welcome to Ubuntu 26.04.1 LTS` という起動時の表示）と `/usr/lib/kw-distro`（`ubuntu`）を書き換えるか。公開してよいかを Canonical に照会するか。 |
| ROS の商標 | [ROS Trademark Rules and Guidelines 2022](https://web.archive.org/web/2024/https://www.ros.org/imgs/TrademarkRulesAndGuidelines2022.pdf)（Wayback のコピー）は、製品名への使用に承認が要るとしています。「X, powered by ROS」のような書き方は許され、初出には ™ を付けます。 | タイトルを「ROS™ 2 Lyrical in your browser」とし、帰属表示を置きました。<br>**要確認**：現在の商標権者（OSRF から OSRA へ移ったかどうか）。ドメイン名に「ros」を含めないこと。 |
| Docker 公式イメージ `ros` | [docs/ros の License 節](https://github.com/docker-library/docs/blob/master/ros/README.md#license)には、イメージ固有の追加条件は見当たりません。 | 中身のパッケージごとに、上の対応を取れば足ります。 |

## 決定事項（2026-12-03）

- 商標：イメージ内の Ubuntu の表示（os-release、起動時のメッセージ）は残したまま公開します。Canonical の承認を要するリスクは承知のうえです。
- ソース：改変していない上流のソフトウェア（Ubuntu と ROS のパッケージ、unkernel）はミラーしません。ライセンスのページから上流のソースへリンクします。改変したもの（`rootfs/` など）は `project.tar.gz` として R2 に置きます。GPL-2.0 §3 の「同じ場所から」の要件と、アーカイブから古い版が消えるリスク（2026-12-03 の時点で、6 件のソースパッケージがすでに現行アーカイブにありません）は残ります。
- ページ：Cloudflare Pages に置きます（COOP/COEP 付き）。

## 未決事項

1. Canonical への照会を公開前に行うか（イメージ内に残る Ubuntu の表示を含めて）。
2. ソースのミラーの範囲（全部か、GPL/LGPL のみか）。容量の見積もりは `scripts/sources.sh` で出します。
3. ブラウザで wasm やイメージを取得して実行させることが GPL の「頒布」に当たるか。当たるとみなして対応するのが安全です。
4. このリポジトリ自身のライセンス（`rootfs/` の GPL 由来部分は GPL-2.0-or-later。それ以外をどうするか）。
