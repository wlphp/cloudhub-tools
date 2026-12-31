import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, ChevronDown } from "lucide-react";
import type { DevToolboxAesAlgorithm } from "../../platform/clients/devToolbox";

export interface AesAlgorithmMeta {
  label: string;
  keyBytes: 16 | 24 | 32;
  ivBytes: 0 | 12 | 16;
  status: "recommended" | "safe" | "broken";
  badge?: string;
  shortDesc: string;
  hint: string;
}

export const AES_ALGORITHM_META: Record<DevToolboxAesAlgorithm, AesAlgorithmMeta> = {
  "aes-256-gcm": {
    label: "AES-256-GCM",
    keyBytes: 32,
    ivBytes: 12,
    status: "recommended",
    badge: "推荐",
    shortDesc: "32 字节 Key · 12 字节 Nonce · 认证防篡改",
    hint: "现代首选对称加密（AEAD），密文末尾自带 16 字节认证标签，可同时防窃听与防篡改；需 32 字节 Key 与 12 字节 Nonce。",
  },
  "aes-128-gcm": {
    label: "AES-128-GCM",
    keyBytes: 16,
    ivBytes: 12,
    status: "recommended",
    badge: "推荐",
    shortDesc: "16 字节 Key · 12 字节 Nonce · 高速防篡改",
    hint: "TLS 1.3 与主流云服务常用的高性能认证加密（AEAD），自带 16 字节防篡改标签；需 16 字节 Key 与 12 字节 Nonce。",
  },
  "aes-256-cbc": {
    label: "AES-256-CBC",
    keyBytes: 32,
    ivBytes: 16,
    status: "safe",
    shortDesc: "32 字节 Key · 16 字节 IV · PKCS#7 填充",
    hint: "传统高强度分组加密（PKCS#7 填充），广泛兼容 PHP / Java / Go 等后端服务；注意 CBC 本身不防篡改，敏感接口建议优先选 GCM。",
  },
  "aes-192-cbc": {
    label: "AES-192-CBC",
    keyBytes: 24,
    ivBytes: 16,
    status: "safe",
    shortDesc: "24 字节 Key · 16 字节 IV · PKCS#7 填充",
    hint: "24 字节中等长度密钥的 CBC 分组模式（PKCS#7 填充），多用于特定企业规范或历史接口对接。",
  },
  "aes-128-cbc": {
    label: "AES-128-CBC",
    keyBytes: 16,
    ivBytes: 16,
    status: "safe",
    shortDesc: "16 字节 Key · 16 字节 IV · 通用兼容",
    hint: "最常见的传统对称加密模式（PKCS#7 填充），兼容性最好；新项目若无历史包袱建议直接升级到 AES-256-GCM。",
  },
  "aes-256-ctr": {
    label: "AES-256-CTR",
    keyBytes: 32,
    ivBytes: 16,
    status: "safe",
    shortDesc: "32 字节 Key · 16 字节 Counter · 无需填充",
    hint: "计数器流加密模式，明密文等长、无需填充且支持并行计算；但同样不带完整性校验，需配合 HMAC 或改用 GCM。",
  },
  "aes-128-ctr": {
    label: "AES-128-CTR",
    keyBytes: 16,
    ivBytes: 16,
    status: "safe",
    shortDesc: "16 字节 Key · 16 字节 Counter · 无需填充",
    hint: "轻量高速的计数器流模式，常用于流式数据与旧版通信协议；不提供防篡改保护，切勿同一 Key+IV 重复加密不同明文。",
  },
  "aes-128-ecb": {
    label: "AES-128-ECB",
    keyBytes: 16,
    ivBytes: 0,
    status: "broken",
    badge: "不安全",
    shortDesc: "16 字节 Key · 无 IV · 泄露明文规律",
    hint: "ECB 模式不引入随机 IV，相同明文块永远加密成相同密文，极易暴露数据特征与结构；仅用于对接老旧第三方接口，严禁用于新系统。",
  },
  "aes-192-ecb": {
    label: "AES-192-ECB",
    keyBytes: 24,
    ivBytes: 0,
    status: "broken",
    badge: "不安全",
    shortDesc: "24 字节 Key · 无 IV · 仅老接口兼容",
    hint: "ECB 模式存在模式泄露风险，无法隐藏重复明文块；仅限历史系统兼容，新系统请改用 AES-256-GCM。",
  },
  "aes-256-ecb": {
    label: "AES-256-ECB",
    keyBytes: 32,
    ivBytes: 0,
    status: "broken",
    badge: "不安全",
    shortDesc: "32 字节 Key · 无 IV · 仍存在模式泄露",
    hint: "即便使用 256 位密钥，ECB 模式仍会暴露相同明文块规律且无法防篡改；仅限老系统兼容，新系统请改用 AES-256-GCM。",
  },
};

interface AesAlgorithmGroup {
  label: string;
  danger?: boolean;
  items: DevToolboxAesAlgorithm[];
}

const AES_ALGORITHM_GROUPS: AesAlgorithmGroup[] = [
  {
    label: "认证加密（GCM · 防篡改推荐）",
    items: ["aes-256-gcm", "aes-128-gcm"],
  },
  {
    label: "通用分组 / 流模式（CBC / CTR）",
    items: ["aes-256-cbc", "aes-192-cbc", "aes-128-cbc", "aes-256-ctr", "aes-128-ctr"],
  },
  {
    label: "不安全 / 已淘汰（ECB · 仅兼容老系统）",
    danger: true,
    items: ["aes-128-ecb", "aes-192-ecb", "aes-256-ecb"],
  },
];

interface AesAlgorithmSelectProps {
  id?: string;
  value: DevToolboxAesAlgorithm;
  onChange: (value: DevToolboxAesAlgorithm) => void;
}

interface MenuPosition {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

export function AesAlgorithmSelect({ id, value, onChange }: AesAlgorithmSelectProps) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const currentMeta = AES_ALGORITHM_META[value] ?? AES_ALGORITHM_META["aes-128-cbc"];
  const isDanger = currentMeta.status === "broken";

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

  const badgeClass = (status: AesAlgorithmMeta["status"]) => {
    if (status === "broken") return "is-danger";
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
          {AES_ALGORITHM_GROUPS.map(group => (
            <div key={group.label} className="dev-toolbox-algo-group">
              <div className={`dev-toolbox-algo-group-label${group.danger ? " is-danger" : ""}`}>
                {group.danger && <AlertTriangle size={12} aria-hidden="true" />}
                <span>{group.label}</span>
              </div>
              <div className="dev-toolbox-algo-group-list">
                {group.items.map(algo => {
                  const meta = AES_ALGORITHM_META[algo];
                  const selected = algo === value;
                  const itemDanger = meta.status === "broken";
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
