#!/usr/bin/env bash
set -euo pipefail

if [[ ! "$TARGET_IMAGE" =~ ^([a-z0-9-]+\.)+aliyuncs\.com/[a-z0-9][a-z0-9_-]*/[a-z0-9][a-z0-9_.-]*$ ]]; then
  echo "::error::NAS_ACR_IMAGE must be an Alibaba Cloud image repository without a tag"
  exit 1
fi
if [[ -z "$ACR_USERNAME" || -z "$ACR_PASSWORD" ]]; then
  echo "::error::Configure NAS_ACR_USERNAME and NAS_ACR_PASSWORD as repository secrets"
  exit 1
fi
check_head() {
  local remote_head
  remote_head=$(git ls-remote --exit-code origin refs/heads/nas-custom | cut -f1)
  if [[ "$remote_head" != "$EXPECTED_HEAD" ]]; then
    echo "A newer commit superseded this release. Leaving nas-custom unchanged."
    exit 0
  fi
}
check_head
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
auth_file="$tmp/auth.json"
printf '{}\n' > "$auth_file"
printf '%s' "$ACR_PASSWORD" | skopeo login --authfile "$auth_file" \
  --username "$ACR_USERNAME" --password-stdin "${TARGET_IMAGE%%/*}"

# Accept only the exact local single-platform manifest loaded for the smoke tests.
skopeo inspect --raw "oci:$LAYOUT" > "$tmp/candidate"
jq -e '.schemaVersion == 2 and (.layers | length > 0) and (has("manifests") | not)' "$tmp/candidate" >/dev/null
digest="sha256:$(sha256sum "$tmp/candidate" | cut -d' ' -f1)"
release_image="$TARGET_IMAGE:sha-${EXPECTED_HEAD:0:7}"
stable="$TARGET_IMAGE:nas-custom"
copy_image() {
  skopeo copy --authfile "$auth_file" --preserve-digests --retry-times 3 "$1" "docker://$2"
  skopeo inspect --raw --authfile "$auth_file" "docker://$2" > "$tmp/remote"
  if ! cmp -s "$tmp/candidate" "$tmp/remote"; then
    echo "::error::Unexpected remote manifest at $2"
    exit 1
  fi
}
copy_image "oci:$LAYOUT" "$release_image"
if skopeo inspect --raw --authfile "$auth_file" "docker://$stable" > "$tmp/previous"; then
  node scripts/nas-layer-delta.mjs "$tmp/previous" "$tmp/remote" | tee -a "$GITHUB_STEP_SUMMARY"
else
  echo "::warning::Previous ACR manifest unavailable. Skipping the size comparison."
fi
check_head
copy_image "docker://$TARGET_IMAGE@$digest" "$stable"
echo "ACR NAS update image: $stable ($digest)" >> "$GITHUB_STEP_SUMMARY"
