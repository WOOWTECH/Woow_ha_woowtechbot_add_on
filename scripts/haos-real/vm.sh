#!/usr/bin/env bash
# Test branch only (test/haos-real-20261228). Boots the official Home Assistant OS image in QEMU on a GitHub runner
# and gives the other steps a root shell on it (dropbear on port 22222, enabled the documented way: a FAT disk
# labelled CONFIG that carries authorized_keys; the serial console is the fallback). Nothing here leaves the runner.
#   vm.sh fetch     download the pinned release asset and check its sha256 (GitHub release asset digest)
#   vm.sh start     create the CONFIG disk and the VM, start QEMU (KVM when /dev/kvm is usable, otherwise TCG)
#   vm.sh wait      wait for SSH, the Supervisor and (HAOS_NEED_CORE=1) Home Assistant Core on port 8123
#   vm.sh ssh CMD   run CMD as root on the HAOS host
#   vm.sh stop      power the VM off
# Environment: HAOS_ARCH=x86-64|aarch64, HAOS_WORK (default /mnt/haos), HAOS_MEM_MB, HAOS_CPUS.
set -Eeuo pipefail
HAOS_VERSION=18.4
ARCH=${HAOS_ARCH:-x86-64}
W=${HAOS_WORK:-/mnt/haos}
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
case $ARCH in
  x86-64)  ASSET=haos_generic-x86-64-$HAOS_VERSION.img.xz
           SHA=6923ed7407511dc37119a00199575411d93f144fe83f276e7b595fe04acb561c; FMT=raw ;;
  aarch64) ASSET=haos_generic-aarch64-$HAOS_VERSION.qcow2.xz
           SHA=1616dd368542591f7b144fc4b21fae51c8d1d23b4545a5b3904011d11ed724a3; FMT=qcow2 ;;
  *) echo "unknown HAOS_ARCH $ARCH" >&2; exit 2 ;;
esac
DISK=$W/haos.$FMT
SSH_OPTS=(-i "$W/key" -p 22222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR
          -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=8 -o BatchMode=yes)
ssh_() { ssh "${SSH_OPTS[@]}" root@127.0.0.1 "$@"; }
log() { printf '[%(%H:%M:%S)T] %s\n' -1 "$*"; }

kvm_usable() { [ -c /dev/kvm ] && [ -r /dev/kvm ] && [ -w /dev/kvm ]; }

cmd_fetch() {
  mkdir -p "$W"
  local url=https://github.com/home-assistant/operating-system/releases/download/$HAOS_VERSION/$ASSET
  log "download $url"
  curl -fsSL --retry 5 --retry-delay 5 -o "$W/$ASSET" "$url"
  echo "$SHA  $W/$ASSET" | sha256sum -c -
  printf '{"haos_version":"%s","asset":"%s","sha256":"%s","bytes":%s,"source":"%s","check":"sha256sum -c against the GitHub release asset digest"}\n' \
    "$HAOS_VERSION" "$ASSET" "$SHA" "$(stat -c %s "$W/$ASSET")" "$url" > "$W/image.json"
  xz -d -T0 "$W/$ASSET"
  mv "$W/${ASSET%.xz}" "$DISK"
  # The data partition grows to the disk on first boot.
  qemu-img resize -f "$FMT" "$DISK" "${HAOS_DISK_GB:-64}G"
  qemu-img info "$DISK" | head -n 5
}

cmd_start() {
  rm -f "$W/key" "$W/key.pub" "$W/config.img"
  ssh-keygen -q -t ed25519 -N '' -C haos-real-test -f "$W/key"
  truncate -s 16M "$W/config.img"
  mkfs.vfat -n CONFIG "$W/config.img" >/dev/null
  mcopy -i "$W/config.img" "$W/key.pub" ::authorized_keys
  local accel mem=${HAOS_MEM_MB:-8192} cpus=${HAOS_CPUS:-$(nproc)} qemu firmware=()
  if kvm_usable; then accel=kvm; else accel=tcg; fi
  log "accelerator=$accel memory=${mem}MiB cpus=$cpus"
  echo "$accel" > "$W/accel"
  if [ "$ARCH" = x86-64 ]; then
    cp /usr/share/OVMF/OVMF_VARS_4M.fd "$W/vars.fd"
    qemu=(qemu-system-x86_64 -machine q35 -accel "$accel")
    if [ "$accel" = kvm ]; then qemu+=(-cpu host); else qemu+=(-cpu max); fi
    firmware=(-drive if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd -drive if=pflash,format=raw,file="$W/vars.fd")
  else
    cp /usr/share/AAVMF/AAVMF_VARS.fd "$W/vars.fd"
    if [ "$accel" = kvm ]; then qemu=(qemu-system-aarch64 -machine virt,gic-version=host -accel kvm -cpu host)
    else qemu=(qemu-system-aarch64 -machine virt -accel tcg,thread=multi -cpu max,pauth-impdef=on); fi
    firmware=(-drive if=pflash,format=raw,readonly=on,file=/usr/share/AAVMF/AAVMF_CODE.fd -drive if=pflash,format=raw,file="$W/vars.fd")
  fi
  # Core 2026.12 on HAOS answers port 8123 with a 307 to port 80, so the runner forwards 80 as well.
  sudo sysctl -q -w net.ipv4.ip_unprivileged_port_start=80 || :
  "${qemu[@]}" -name haos -smp "$cpus" -m "$mem" "${firmware[@]}" \
    -drive file="$DISK",if=virtio,format="$FMT",cache=unsafe,discard=unmap \
    -device qemu-xhci -drive if=none,id=cfg,format=raw,file="$W/config.img" -device usb-storage,drive=cfg \
    -netdev user,id=n0,hostfwd=tcp:127.0.0.1:8123-:8123,hostfwd=tcp:127.0.0.1:80-:80,hostfwd=tcp:127.0.0.1:22222-:22222 -device virtio-net-pci,netdev=n0 \
    -device virtio-rng-pci \
    -chardev socket,id=s0,path="$W/serial.sock",server=on,wait=off,logfile="$W/serial.log" -serial chardev:s0 \
    -display none -daemonize -pidfile "$W/qemu.pid"
  log "qemu pid $(cat "$W/qemu.pid")"
}

core_up() {
  # While Core is still being downloaded the Supervisor reports version "landingpage" and serves a placeholder.
  local info
  info=$(ssh_ 'docker exec hassio_cli ha core info --raw-json' 2>/dev/null || :)
  grep -q '"result":"ok"' <<<"$info" && ! grep -q '"version":"landingpage"' <<<"$info" || return 1
  # Core's HTTP server answers the onboarding API (following redirects); the origin it ends at is kept in $W/ha-origin.
  local answer code url
  answer=$(curl -s -L --max-redirs 3 --max-time 8 -o /dev/null -w '%{http_code} %{url_effective}' http://127.0.0.1:8123/api/onboarding 2>/dev/null || :)
  code=${answer%% *}; url=${answer#* }
  if [ ! -e "$W/core-first-answer.txt" ] && [[ $code =~ ^[1-5][0-9][0-9]$ && $code != 000 ]]; then
    { echo "first answer from Core at $(date -u +%FT%TZ): $code at $url"; for p in /api/onboarding /manifest.json /; do
        echo "== GET :8123$p"; curl -s --max-time 5 -D - -o /dev/null "http://127.0.0.1:8123$p" | tr -d '\r' | grep -i -E '^(HTTP|location|content-type|server)' ; done
      echo "== GET :80/api/onboarding"; curl -s --max-time 5 -D - -o /dev/null http://127.0.0.1/api/onboarding | tr -d '\r' | grep -i -E '^(HTTP|location|content-type|server)'; } > "$W/core-first-answer.txt" 2>&1
    cat "$W/core-first-answer.txt"
  fi
  [ "$code" = 200 ] || return 1
  python3 -c 'import sys, urllib.parse as u; p = u.urlsplit(sys.argv[1]); print(f"{p.scheme}://{p.netloc}")' "$url" > "$W/ha-origin"
  log "Core answers the onboarding API at $(cat "$W/ha-origin")"
}

cmd_wait() {
  local limit=${HAOS_WAIT_MIN:-45} start=$SECONDS ssh_ok=0 fallback_done=0 page_since=0 running_since=0
  while (( SECONDS - start < limit * 60 )); do
    kill -0 "$(cat "$W/qemu.pid")" 2>/dev/null || { log "qemu exited"; tail -c 4000 "$W/serial.log" || :; return 1; }
    if (( ! ssh_ok )) && ssh_ true 2>/dev/null; then ssh_ok=1; log "ssh up after $((SECONDS - start)) s"; fi
    if (( ! ssh_ok )); then
      local code
      code=$(curl -s --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8123/ 2>/dev/null || :)
      if [[ $code =~ ^[23] ]] && (( page_since == 0 )); then page_since=$SECONDS; log "port 8123 answers ($code); waiting for ssh"; fi
      # The CONFIG import did not enable SSH within 4 minutes of the landing page: use the serial console once.
      if (( page_since > 0 && SECONDS - page_since > 240 && ! fallback_done )); then
        fallback_done=1; log "ssh still down: enabling it from the serial console"
        python3 -I "$HERE/serial-login.py" "$W/serial.sock" "$W/key.pub" || log "serial fallback failed"
      fi
      sleep 10; continue
    fi
    # The Supervisor updates itself on its first start and restarts; wait until it is running and up to date
    # (or has been running for 10 minutes without updating).
    local sinfo info
    sinfo=$(ssh_ 'docker exec hassio_cli ha supervisor info --raw-json' 2>/dev/null || :)
    info=$(ssh_ 'docker exec hassio_cli ha info --raw-json' 2>/dev/null || :)
    if grep -q '"result":"ok"' <<<"$sinfo" && grep -q '"state":"running"' <<<"$info"; then
      (( running_since == 0 )) && { running_since=$SECONDS; log "supervisor running: $(grep -o '"version":"[^"]*"' <<<"$sinfo" | head -n 1)"; }
      if grep -q '"update_available":false' <<<"$sinfo" || (( SECONDS - running_since > 600 )); then
        if [ "${HAOS_NEED_CORE:-0}" != 1 ] || core_up; then
          log "ready after $((SECONDS - start)) s (accelerator $(cat "$W/accel")); supervisor $(grep -o '"version":"[^"]*"' <<<"$sinfo" | head -n 1)"
          return 0
        fi
      fi
    else
      running_since=0
    fi
    if (( (SECONDS - start) % 60 < 10 )); then
      log "waiting: $(ssh_ 'docker ps --format "{{.Names}}" | sort | tr "\n" " "' 2>/dev/null || echo 'docker not ready')"
      log "  supervisor: $(grep -o '"update_available":[a-z]*' <<<"$sinfo" | head -n 1) state: $(grep -o '"state":"[a-z]*"' <<<"$info" | head -n 1)"
      log "  core: $(ssh_ 'docker exec hassio_cli ha core info --raw-json' 2>/dev/null | grep -o '"version":"[^"]*"' | head -n 1)" \
          "onboarding http $(curl -s --max-time 5 -o /dev/null -w '%{http_code} %{redirect_url}' http://127.0.0.1:8123/api/onboarding || :)"
    fi
    sleep 10
  done
  log "timed out after $limit min"
  tail -c 6000 "$W/serial.log" || :
  return 1
}

cmd_stop() {
  if [ -f "$W/qemu.pid" ] && kill -0 "$(cat "$W/qemu.pid")" 2>/dev/null; then
    ssh_ 'docker exec hassio_cli ha host shutdown' >/dev/null 2>&1 || :
    for _ in $(seq 1 30); do kill -0 "$(cat "$W/qemu.pid")" 2>/dev/null || break; sleep 2; done
    kill "$(cat "$W/qemu.pid")" 2>/dev/null || :
  fi
}

c=${1:?usage: vm.sh fetch|start|wait|ssh|stop}; shift
case $c in
  fetch) cmd_fetch ;;
  start) cmd_start ;;
  wait) cmd_wait ;;
  ssh) ssh_ "$@" ;;
  stop) cmd_stop ;;
  *) echo "unknown command $c" >&2; exit 2 ;;
esac
