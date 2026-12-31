import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, ChevronDown } from "lucide-react";
import type { DevToolboxHashAlgorithm } from "../../platform/clients/devToolbox";

export interface HashAlgorithmMeta {
  label: string;
  status: "broken" | "legacy" | "recommended" | "safe";
  badge?: string;
  shortDesc: string;
  hint: string;
}

export const HASH_ALGORITHM_META: Record<DevToolboxHashAlgorithm, HashAlgorithmMeta> = {
  md5: {
    label: "MD5",
    status: "broken",
    badge: "已攻破",
    shortDesc: "32/16 位 · 严禁密码与签名",
    hint: "MD5 已被碰撞攻击彻底攻破，严禁用于密码存储、数字签名或防篡改；仅可用于老系统兼容或非安全场景的文件校验。",
  },
  sha1: {
    label: "SHA-1",
    status: "broken",
    badge: "已攻破",
    shortDesc: "存在实际碰撞，勿用于新系统",
    hint: "SHA-1 已被实际碰撞攻击（SHAttered）攻破，各大浏览器与 CA 均已淘汰；仅用于旧接口兼容或 Git 历史校验，新系统请改用 SHA-256。",
  },
  sha224: {
    label: "SHA-224",
    status: "safe",
    shortDesc: "较短摘要校验（56 位）",
    hint: "SHA-256 的 224 位截断版（56 位 Hex），安全性可靠，适合需要较短摘要长度的校验场景。",
  },
  sha256: {
    label: "SHA-256",
    status: "recommended",
    badge: "推荐",
    shortDesc: "通用校验 / 内容指纹（64 位）",
    hint: "最通用的安全摘要算法（64 位 Hex），广泛用于文件完整性校验、内容指纹与接口摘要（存密码请使用右侧 Pepper + Argon2id）。",
  },
  sha384: {
    label: "SHA-384",
    status: "safe",
    shortDesc: "高安全 · 金融 / 政企（96 位）",
    hint: "SHA-512 的 384 位截断版（96 位 Hex），抗长度扩展攻击，常用于金融、政企及高安全 TLS 证书场景。",
  },
  sha512: {
    label: "SHA-512",
    status: "safe",
    shortDesc: "高安全 · 64 位高速（128 位）",
    hint: "高安全强度摘要（128 位 Hex），在 64 位处理器上计算速度甚至快于 SHA-256。",
  },
  "sha512-256": {
    label: "SHA-512/256",
    status: "safe",
    shortDesc: "抗长度扩展 · 64 位高速（64 位）",
    hint: "64 位架构高速安全摘要（64 位 Hex），兼具 SHA-512 的运算速度与天然抗长度扩展攻击特性。",
  },
  "hmac-md5": {
    label: "HMAC-MD5",
    status: "legacy",
    badge: "不推荐",
    shortDesc: "底层 MD5 已过时，仅老接口兼容",
    hint: "底层 MD5 已被攻破且逐步废弃，仅用于兼容老旧第三方接口签名；新系统请直接使用 HMAC-SHA256。",
  },
  "hmac-sha1": {
    label: "HMAC-SHA1",
    status: "legacy",
    badge: "不推荐",
    shortDesc: "底层 SHA-1 已淘汰，仅旧接口 / TOTP",
    hint: "底层 SHA-1 已被攻破，目前仅常见于历史 OAuth 1.0 / 旧版 OSS / TOTP 兼容；新系统建议改用 HMAC-SHA256。",
  },
  "hmac-sha256": {
    label: "HMAC-SHA256",
    status: "recommended",
    badge: "推荐",
    shortDesc: "开放接口 / Webhook / JWT HS256",
    hint: "开放平台、Webhook 回调、API 防篡改与 JWT (HS256) 最常用的带密钥签名算法。",
  },
  "hmac-sha384": {
    label: "HMAC-SHA384",
    status: "safe",
    shortDesc: "高安全接口 / JWT HS384",
    hint: "高安全强度接口签名算法，常用于金融/合规接口与 JWT (HS384)。",
  },
  "hmac-sha512": {
    label: "HMAC-SHA512",
    status: "safe",
    shortDesc: "高安全接口 / JWT HS512",
    hint: "最高强度 SHA-2 系列 HMAC 签名算法，常用于高安全接口鉴权与 JWT (HS512)。",
  },
};

export function isHmacAlgorithm(algo: DevToolboxHashAlgorithm) {
  return algo.startsWith("hmac-");
}

interface HashAlgorithmGroup {
  label: string;
  danger?: boolean;
  items: DevToolboxHashAlgorithm[];
}

const HASH_ALGORITHM_GROUPS: HashAlgorithmGroup[] = [
  {
    label: "安全摘要（SHA-2 系列）",
    items: ["sha256", "sha384", "sha512", "sha512-256", "sha224"],
  },
  {
    label: "接口密钥签名（HMAC）",
    items: ["hmac-sha256", "hmac-sha384", "hmac-sha512"],
  },
  {
    label: "已攻破 / 不推荐（仅兼容老系统）",
    danger: true,
    items: ["md5", "sha1", "hmac-md5", "hmac-sha1"],
  },
];

interface HashAlgorithmSelectProps {
  id?: string;
  value: DevToolboxHashAlgorithm;
  onChange: (value: DevToolboxHashAlgorithm) => void;
}

interface MenuPosition {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

export function HashAlgorithmSelect({ id, value, onChange }: HashAlgorithmSelectProps) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const currentMeta = HASH_ALGORITHM_META[value] ?? HASH_ALGORITHM_META.sha256;
  const isDanger = currentMeta.status === "broken" || currentMeta.status === "legacy";

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const viewportW = window.innerWidth;
      const viewportH = window.innerHeight;
      const width = Math.min(Math.max(rect.width, 356), viewportW - 24);
      const left = Math.max(12, Math.min(rect.left, viewportW - width - 12));
      const spaceBelow = viewportH - rect.bottom - 14;
      const spaceAbove = rect.top - 14;
      const openUpward = spaceBelow < 240 && spaceAbove > spaceBelow;
      if (openUpward) {
        setMenuPos({
          bottom: viewportH - rect.top + 5,
          left,
          width,
          maxHeight: Math.min(380, Math.max(180, spaceAbove)),
        });
      } else {
        setMenuPos({
          top: rect.bottom + 5,
          left,
          width,
          maxHeight: Math.min(380, Math.max(180, spaceBelow)),
        });
      }
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const badgeClass = (status: HashAlgorithmMeta["status"]) => {
    if (status === "broken") return "is-danger";
    if (status === "legacy") return "is-warn";
    if (status === "recommended") return "is-ok";
    return "";
  };

  return (
    <div className="dev-toolbox-algo-select">
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={`dev-toolbox-algo-trigger${open ? " is-open" : ""}${isDanger ? " is-danger" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="dev-toolbox-algo-trigger-main">
          <span className="dev-toolbox-algo-trigger-name">{currentMeta.label}</span>
          {currentMeta.badge && (
            <span className={`dev-toolbox-algo-pill ${badgeClass(currentMeta.status)}`}>
              {currentMeta.badge}
            </span>
          )}
        </span>
        <ChevronDown size={14} className="dev-toolbox-algo-chevron" aria-hidden="true" />
      </button>

      {open && menuPos && createPortal(
        <div
          ref={menuRef}
          className="dev-toolbox-algo-menu"
          role="listbox"
          style={{
            top: menuPos.top,
            bottom: menuPos.bottom,
            left: menuPos.left,
            width: menuPos.width,
            maxHeight: menuPos.maxHeight,
          }}
        >
          {HASH_ALGORITHM_GROUPS.map(group => (
            <div key={group.label} className="dev-toolbox-algo-group">
              <div className={`dev-toolbox-algo-group-label${group.danger ? " is-danger" : ""}`}>
                {group.danger && <AlertTriangle size={12} aria-hidden="true" />}
                <span>{group.label}</span>
              </div>
              <div className="dev-toolbox-algo-group-list">
                {group.items.map(algo => {
                  const meta = HASH_ALGORITHM_META[algo];
                  const selected = algo === value;
                  const itemDanger = meta.status === "broken" || meta.status === "legacy";
                  return (
                    <button
                      key={algo}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`dev-toolbox-algo-option${selected ? " is-selected" : ""}${itemDanger ? " is-danger" : ""}`}
                      onClick={() => {
                        onChange(algo);
                        setOpen(false);
                      }}
                    >
                      <span className="dev-toolbox-algo-option-head">
                        <span className="dev-toolbox-algo-option-name">{meta.label}</span>
                        {meta.badge && (
                          <span className={`dev-toolbox-algo-pill ${badgeClass(meta.status)}`}>
                            {meta.badge}
                          </span>
                        )}
                        {selected && <Check size={13} className="dev-toolbox-algo-option-check" aria-hidden="true" />}
                      </span>
                      <span className="dev-toolbox-algo-option-desc">{meta.shortDesc}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
