export type PanelInstallAction = "install" | "mount_and_install" | "mount_only";

export const DATA_DISK_CANDIDATES = ["/dev/vdb", "/dev/xdb", "/dev/sdb", "/dev/xvdb"] as const;

export const MOUNT_SCRIPT_PATH = "/tmp/cloudhub_mount_www.sh";
export const INSTALL_SCRIPT_PATH = "/tmp/cloudhub_panel_install.sh";

export function pickHeredocDelimiter(base: string, content: string): string {
  const lines = content.split(/\r?\n/);
  let delimiter = base;
  let index = 1;
  while (lines.some((line) => line.trim() === delimiter)) {
    delimiter = `${base}_${index}`;
    index += 1;
  }
  return delimiter;
}

export function buildDiskMountScripts(options: {
  action: "mount_and_install" | "mount_only";
  installCommand?: string;
}): {
  mountFile: string;
  installFile: string;
  mountScript: string;
  installScript: string;
  withInstall: boolean;
} {
  const withInstall = options.action === "mount_and_install";
  const normalizedInstall = (options.installCommand ?? "").replace(/\r\n/g, "\n").trim();
  const modeFlag = withInstall ? "1" : "0";

  const mountScriptLines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    `MOUNT_WITH_INSTALL=${modeFlag}`,
    `MOUNT_SCRIPT=${MOUNT_SCRIPT_PATH}`,
    `INSTALL_SCRIPT=${INSTALL_SCRIPT_PATH}`,
    'cleanup() { rm -f "$MOUNT_SCRIPT" "$INSTALL_SCRIPT"; }',
    "trap cleanup EXIT",
    "",
    '[ "$(id -u)" -eq 0 ] || { echo "[中止] 请使用 root 执行"; exit 1; }',
    "for cmd in lsblk blkid fdisk mkfs.ext4 mount mountpoint df; do",
    '  command -v "$cmd" >/dev/null 2>&1 || { echo "[中止] 缺少命令: $cmd"; exit 1; }',
    "done",
    "",
    `CANDIDATES=(${DATA_DISK_CANDIDATES.join(" ")})`,
    "FOUND=()",
    "CLEAN=()",
    "DIRTY=()",
    "HARD_BLOCKED=()",
    "",
    'echo "========== 环境检测 =========="',
    'for d in "${CANDIDATES[@]}"; do',
    '  [ -b "$d" ] || continue',
    '  FOUND+=("$d")',
    '  dtype="$(lsblk -dn -o TYPE "$d" 2>/dev/null || true)"',
    '  dsize="$(lsblk -dn -o SIZE "$d" 2>/dev/null || echo "?")"',
    '  parts="$(lsblk -nr -o NAME "$d" 2>/dev/null | sed \'/^$/d\' | wc -l)"',
    '  mnts="$(lsblk -nr -o MOUNTPOINT "$d" 2>/dev/null | tr -d \'[:space:]\')"',
    '  fs="$(lsblk -nr -o FSTYPE "$d" 2>/dev/null | tr -d \'[:space:]\')"',
    '  sig="$(blkid -p "$d" 2>/dev/null || true)"',
    "  in_fstab=0",
    '  grep -qE "^[[:space:]]*${d}([0-9]+)?[[:space:]]" /etc/fstab && in_fstab=1',
    "",
    "  hard_reasons=()",
    '  [ "$dtype" != "disk" ] && hard_reasons+=("非整盘:$dtype")',
    '  [ -n "$mnts" ] && hard_reasons+=("已挂载")',
    '  [ "$in_fstab" -eq 1 ] && hard_reasons+=("已在fstab")',
    "",
    "  wipe_reasons=()",
    '  [ "$parts" -gt 1 ] && wipe_reasons+=("已有分区")',
    '  [ -n "$fs" ] && wipe_reasons+=("有文件系统:$fs")',
    '  [ -n "$sig" ] && wipe_reasons+=("有磁盘签名/分区表")',
    "",
    '  if [ "${#hard_reasons[@]}" -gt 0 ]; then',
    '    HARD_BLOCKED+=("$d")',
    '    echo "[磁盘] $d ($dsize) -> 禁止操作 (${hard_reasons[*]} ${wipe_reasons[*]})"',
    '    lsblk -o NAME,SIZE,TYPE,FSTYPE,LABEL,MOUNTPOINT "$d" 2>/dev/null || true',
    '  elif [ "${#wipe_reasons[@]}" -gt 0 ]; then',
    '    DIRTY+=("$d")',
    '    echo "[磁盘] $d ($dsize) -> 已分区/已格式化但未挂载 (${wipe_reasons[*]})"',
    '    lsblk -o NAME,SIZE,TYPE,FSTYPE,LABEL,MOUNTPOINT "$d" 2>/dev/null || true',
    "  else",
    '    CLEAN+=("$d")',
    '    echo "[磁盘] $d ($dsize) -> 未分区/未格式化/未挂载"',
    "  fi",
    "done",
    "",
    '[ "${#FOUND[@]}" -eq 0 ] && echo "[磁盘] 未检测到候选磁盘: ${CANDIDATES[*]}"',
    "",
    "bt_hits=()",
    '[ -d /www/server/panel ] && bt_hits+=("/www/server/panel")',
    '[ -e /etc/init.d/bt ] && bt_hits+=("/etc/init.d/bt")',
    'command -v bt >/dev/null 2>&1 && bt_hits+=("bt命令")',
    'if [ "${#bt_hits[@]}" -gt 0 ]; then',
    '  echo "[宝塔] 已安装 (${bt_hits[*]})"',
    "else",
    '  echo "[宝塔] 未检测到宝塔面板"',
    "fi",
    "",
    "www_mounted=0; mountpoint -q /www 2>/dev/null && www_mounted=1",
    'www_nonempty=0; [ -d /www ] && [ -n "$(ls -A /www 2>/dev/null)" ] && www_nonempty=1',
    "www_fstab=0; grep -qE '^[[:space:]]*[^#[:space:]]+[[:space:]]+/www([[:space:]]|$)' /etc/fstab && www_fstab=1",
    'echo "[目录] /www 已挂载:$www_mounted 已有文件:$www_nonempty fstab已有记录:$www_fstab"',
    'echo "=============================="',
    "",
    "BLOCKED=0",
    '[ "${#HARD_BLOCKED[@]}" -gt 0 ] && { echo "[中止] 检测到已挂载、已在 fstab 或非整盘的候选磁盘，为防破坏正在使用的数据已停止"; BLOCKED=1; }',
    '[ "${#bt_hits[@]}" -gt 0 ] && { echo "[中止] 已安装宝塔面板，禁止直接挂载覆盖 /www"; BLOCKED=1; }',
    '[ "$www_mounted" -eq 1 ] && { echo "[中止] /www 已是挂载点"; BLOCKED=1; }',
    '[ "$www_nonempty" -eq 1 ] && { echo "[中止] /www 目录非空，挂载会隐藏已有文件"; BLOCKED=1; }',
    '[ "$www_fstab" -eq 1 ] && { echo "[中止] /etc/fstab 已存在 /www 挂载记录"; BLOCKED=1; }',
    '[ "${#FOUND[@]}" -gt 1 ] && { echo "[中止] 检测到多块候选磁盘 (${FOUND[*]})，请人工确认后再操作"; BLOCKED=1; }',
    'if [ "$MOUNT_WITH_INSTALL" -eq 0 ] && [ "${#FOUND[@]}" -eq 0 ]; then',
    '  echo "[中止] 未检测到可操作的候选磁盘"',
    "  BLOCKED=1",
    "fi",
    '[ "$BLOCKED" -eq 1 ] && exit 1',
    "",
    'NEED_MOUNT=0',
    'FORCE_REPARTITION=0',
    'TARGET=""',
    'PART=""',
    'if [ "${#CLEAN[@]}" -eq 1 ]; then',
    "  NEED_MOUNT=1",
    '  TARGET="${CLEAN[0]}"',
    'elif [ "${#DIRTY[@]}" -eq 1 ]; then',
    "  NEED_MOUNT=1",
    "  FORCE_REPARTITION=1",
    '  TARGET="${DIRTY[0]}"',
    "fi",
    "",
    'if [ "$NEED_MOUNT" -eq 1 ]; then',
    '  SIZE_BYTES="$(lsblk -bdn -o SIZE "$TARGET" 2>/dev/null || echo 0)"',
    '  if [ "$SIZE_BYTES" -gt 2199023255552 ]; then',
    '    echo "[中止] $TARGET 容量超过 2TiB，fdisk MBR 会截断，请改用 parted GPT"',
    "    exit 1",
    "  fi",
    '  PART="${TARGET}1"',
    '  if [ "$FORCE_REPARTITION" -eq 1 ]; then',
    '    echo "[警告] 检测到 $TARGET 已存在分区/文件系统，继续将清除该磁盘全部数据并重新分区、格式化为 ext4 挂载到 /www！"',
    '    if [ "$MOUNT_WITH_INSTALL" -eq 1 ]; then',
    '      echo "即将执行: 清除 $TARGET 旧分区签名 -> 重建分区 $PART -> mkfs.ext4 -F $PART -> 写入 /etc/fstab(UUID) -> mount -a -> 安装面板"',
    "    else",
    '      echo "即将执行: 清除 $TARGET 旧分区签名 -> 重建分区 $PART -> mkfs.ext4 -F $PART -> 写入 /etc/fstab(UUID) -> mount -a"',
    "    fi",
    '    read -r -p "强制重建确认: 请输入 y 清除 $TARGET 并重新分区挂载（其他任意输入取消）: " ANS',
    "  else",
    '    if [ "$MOUNT_WITH_INSTALL" -eq 1 ]; then',
    '      echo "即将执行: 创建 /www -> 分区 $TARGET -> mkfs.ext4 $PART -> 写入 /etc/fstab(UUID) -> mount -a -> 安装面板"',
    "    else",
    '      echo "即将执行: 创建 /www -> 分区 $TARGET -> mkfs.ext4 $PART -> 写入 /etc/fstab(UUID) -> mount -a"',
    "    fi",
    '    read -r -p "确认无误并继续? 请输入 y 执行（其他任意输入取消）: " ANS',
    "  fi",
    "else",
    '  echo "未发现候选数据盘，跳过分区挂载，将直接在系统盘执行安装命令"',
    '  read -r -p "确认无误并继续? 请输入 y 执行（其他任意输入取消）: " ANS',
    "fi",
    "",
    'if [ "$ANS" != "y" ] && [ "$ANS" != "Y" ]; then',
    '  echo "已取消，未做任何修改。"',
    "  exit 0",
    "fi",
    "",
    'if [ "$NEED_MOUNT" -eq 1 ]; then',
    '  if [ "$FORCE_REPARTITION" -eq 1 ]; then',
    '    if [ -n "$(lsblk -nr -o MOUNTPOINT "$TARGET" 2>/dev/null | tr -d \'[:space:]\')" ]; then',
    '      echo "[中止] $TARGET 当前存在挂载点，已取消清除"',
    "      exit 1",
    "    fi",
    '    if command -v wipefs >/dev/null 2>&1; then',
    '      target_base="$(basename "$TARGET")"',
    '      while read -r dev_name; do',
    '        [ -z "$dev_name" ] && continue',
    '        [ "$dev_name" = "$target_base" ] && continue',
    '        [ -b "/dev/$dev_name" ] && wipefs -a "/dev/$dev_name" || true',
    '      done < <(lsblk -nr -o NAME "$TARGET" 2>/dev/null)',
    '      wipefs -a "$TARGET" || true',
    "    fi",
    "  fi",
    "",
    "  mkdir -p /www",
    '  if [ "$FORCE_REPARTITION" -eq 1 ]; then',
    '    printf \'o\\nn\\np\\n1\\n\\n\\nw\\n\' | fdisk "$TARGET"',
    "  else",
    '    printf \'n\\np\\n1\\n\\n\\nw\\n\' | fdisk "$TARGET"',
    "  fi",
    '  command -v partprobe >/dev/null 2>&1 && partprobe "$TARGET" || true',
    '  command -v blockdev >/dev/null 2>&1 && blockdev --rereadpt "$TARGET" >/dev/null 2>&1 || true',
    '  command -v udevadm >/dev/null 2>&1 && udevadm settle || true',
    '  for _ in 1 2 3 4 5; do',
    '    [ -b "$PART" ] && break',
    "    sleep 1",
    "  done",
    '  [ -b "$PART" ] || { echo "[失败] 未找到新分区 $PART，请检查 fdisk -l"; exit 1; }',
    "",
    '  if [ "$FORCE_REPARTITION" -eq 1 ]; then',
    '    mkfs.ext4 -F "$PART"',
    "  else",
    '    mkfs.ext4 "$PART"',
    "  fi",
    '  UUID="$(blkid -s UUID -o value "$PART" || true)"',
    '  [ -n "$UUID" ] || { echo "[失败] 无法获取 $PART 的 UUID"; exit 1; }',
    "",
    '  cp -a /etc/fstab "/etc/fstab.bak.$(date +%Y%m%d%H%M%S)"',
    '  [ -s /etc/fstab ] && [ -n "$(tail -c1 /etc/fstab)" ] && echo >> /etc/fstab',
    '  echo "UUID=$UUID /www ext4 defaults 0 0" >> /etc/fstab',
    "  mount -a",
    '  mountpoint -q /www || { echo "[失败] /www 挂载校验未通过"; exit 1; }',
    '  echo "[完成] $PART 已挂载到 /www:"',
    "  df -h /www",
    "fi",
    "",
    'if [ "$MOUNT_WITH_INSTALL" -eq 1 ]; then',
    '  echo "========== 开始安装面板 =========="',
    '  bash "$INSTALL_SCRIPT"',
    "fi",
  ];

  return {
    mountFile: MOUNT_SCRIPT_PATH,
    installFile: INSTALL_SCRIPT_PATH,
    mountScript: `${mountScriptLines.join("\n")}\n`,
    installScript: normalizedInstall ? `${normalizedInstall}\n` : "",
    withInstall,
  };
}

export function buildDiskMountCommand(options: {
  action: "mount_and_install" | "mount_only";
  installCommand?: string;
}): string {
  const { mountFile, installFile, mountScript, installScript, withInstall } = buildDiskMountScripts(options);
  const trimmedMount = mountScript.replace(/\n$/, "");
  const trimmedInstall = installScript.replace(/\n$/, "");
  const mountDelimiter = pickHeredocDelimiter("__CH_MOUNT_EOF__", trimmedMount);

  if (withInstall) {
    const installDelimiter = pickHeredocDelimiter("__CH_INSTALL_EOF__", trimmedInstall);
    return [
      `cat <<'${installDelimiter}' > ${installFile}`,
      trimmedInstall,
      installDelimiter,
      `cat <<'${mountDelimiter}' > ${mountFile} && bash ${mountFile}`,
      trimmedMount,
      mountDelimiter,
    ].join("\n");
  }

  return [
    `cat <<'${mountDelimiter}' > ${mountFile} && bash ${mountFile}`,
    trimmedMount,
    mountDelimiter,
  ].join("\n");
}
