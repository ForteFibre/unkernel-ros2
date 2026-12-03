#!/usr/bin/env bash
# Publishes one versioned set: the image, its package manifest and the
# source of this project's own changes to R2, and the page (web/dist) to
# Cloudflare Pages. Unmodified upstream software (Ubuntu and ROS packages,
# unkernel) is not mirrored: the licenses page links to its upstream source
# (a decision recorded in docs/licensing.md).
# Nothing is overwritten: every object's key carries the image's hash, so a
# browser or cache holding ranges of an older image never mixes the two.
#
#   R2_BUCKET    the R2 bucket (uploads go through `wrangler r2 object put --remote`)
#   PUBLIC_URL   the bucket's public URL, e.g. https://demo-assets.example.com
#   STEP         all (default), sources, upload, page: run one step only
#
# The Pages project (its name and output directory) is wrangler.jsonc.
#
# The bucket's CORS policy must allow GET and HEAD from the page's origin
# with the Range header and expose Content-Range, Content-Length and
# Accept-Ranges (r2-cors.json; `pnpm exec wrangler r2 bucket cors set BUCKET --file r2-cors.json`).
set -euo pipefail
cd "$(dirname "$0")/.."

: "${R2_BUCKET:?R2 bucket name}" "${PUBLIC_URL:?public URL of the bucket}"
STEP=${STEP:-all}
img=out/ros2-lyrical-arm64.erofs
[ -f "$img" ] || { echo "no $img: run ./build.sh" >&2; exit 1; }
hash=$(sha256sum "$img" | cut -c1-12)
name=ros2-lyrical-arm64-$hash.erofs
set_dir=build/publish/$hash
unkernel_version=$(node -p 'require("./node_modules/unkernel/package.json").version')
digest=$(docker image inspect ros:lyrical-ros-base --format '{{index .RepoDigests 0}}' | sed 's/.*@//')
mkdir -p "$set_dir"

if [ "$STEP" = all ] || [ "$STEP" = sources ]; then
	node scripts/manifest.ts "$img" "$set_dir/manifest.tsv"
	# This project's own files (the modified GPL files among them).
	git ls-files -z --cached --others --exclude-standard | tar --null -T - -czf "$set_dir/project.tar.gz"
fi

if [ "$STEP" = all ] || [ "$STEP" = upload ]; then
	put() { pnpm exec wrangler r2 object put "$R2_BUCKET/$1" --remote --file "$2" --content-type "$3" \
		--cache-control "public, max-age=31536000, immutable"; }
	put "images/$name" "$img" application/octet-stream
	put "source/$hash/manifest.tsv" "$set_dir/manifest.tsv" "text/tab-separated-values; charset=utf-8"
	put "source/$hash/project.tar.gz" "$set_dir/project.tar.gz" application/gzip
fi

if [ "$STEP" = all ] || [ "$STEP" = page ]; then
	mkdir -p web/public/licenses/unkernel web/public/licenses/xterm
	cp node_modules/unkernel/{LICENSE,LICENSE-MIT,THIRD-PARTY.md} web/public/licenses/unkernel/
	cp node_modules/@xterm/xterm/LICENSE web/public/licenses/xterm/
	VITE_IMAGE_URL="$PUBLIC_URL/images/$name" VITE_IMAGE_NAME="$name" \
	VITE_SOURCE_URL="$PUBLIC_URL/source/$hash" VITE_UNKERNEL_VERSION="$unkernel_version" \
	VITE_ROS_IMAGE_DIGEST="$digest" \
		pnpm exec vite build --config web/vite.config.ts
	pnpm exec wrangler pages deploy
fi
echo "publish: image $PUBLIC_URL/images/$name"
