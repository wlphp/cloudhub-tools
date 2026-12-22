import { useRef, useState } from "react";
import { BadgeCheck, Crown, ShieldCheck } from "lucide-react";
import { runningInTauri, runningOnPhone } from "../platform/api";
import { SharedDialog } from "../shared/SharedDialog";
import { memberClient, type Member } from "../platform/clients/member";
import { MemberAvatar } from "../features/member/MemberDialog";

export type MemberIdentityKind = "vip" | "experience_officer" | "super_admin";

const identityInfo: Record<MemberIdentityKind, { label: string; subtitle: string; color: string; icon: typeof Crown }> = {
  vip: { label: "VIP 会员", subtitle: "尊享会员权益，感谢一路相伴。", color: "#e8b94f", icon: Crown },
  experience_officer: { label: "产品体验官", subtitle: "感谢参与产品体验，期待你的反馈。", color: "#f0c76e", icon: BadgeCheck },
  super_admin: { label: "超级管理员", subtitle: "云枢工具箱管理身份。", color: "#a9a4ff", icon: ShieldCheck },
};

const CARD_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function loadSvgElementAsImage(svg: SVGSVGElement | null, fallbackStroke?: string): Promise<HTMLImageElement | null> {
  if (!svg) return Promise.resolve(null);
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  if (fallbackStroke) {
    const stroke = clone.getAttribute("stroke");
    if (!stroke || stroke === "currentColor") clone.setAttribute("stroke", fallbackStroke);
    clone.style.color = fallbackStroke;
  }
  const xml = new XMLSerializer().serializeToString(clone);
  const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawSpacedText(ctx: CanvasRenderingContext2D, text: string, centerX: number, y: number, spacing: number) {
  const chars = Array.from(text);
  const widths = chars.map(ch => ctx.measureText(ch).width);
  const totalWidth = widths.reduce((sum, w) => sum + w, 0) + Math.max(0, chars.length - 1) * spacing;
  let cursor = centerX - totalWidth / 2;
  const previousAlign = ctx.textAlign;
  ctx.textAlign = "left";
  for (let i = 0; i < chars.length; i += 1) {
    ctx.fillText(chars[i], cursor, y);
    cursor += widths[i] + spacing;
  }
  ctx.textAlign = previousAlign;
}

async function saveIdentityCard(
  member: Member,
  identity: MemberIdentityKind,
  cardElement: HTMLElement | null,
) {
  const info = identityInfo[identity];
  const isSuperAdmin = identity === "super_admin";
  const subtitle = identity === "vip" && !member.is_vip ? "VIP 权益暂未开通" : info.subtitle;
  const displayName = member.nickname?.trim() || member.email;
  const metaText = `会员 ID · ${member.id}  ·  加入日期 · ${member.created_at.slice(0, 10)}`;

  const ribbonColor = isSuperAdmin ? "#d4d1ff" : "#ffdf8d";
  const avatarContainer = cardElement?.querySelector<HTMLElement>(".mobile-identity-avatar .app-sidebar-avatar") ?? null;
  const avatarBg = avatarContainer ? getComputedStyle(avatarContainer).backgroundColor : "#f4e3d4";
  const hasVipRing = Boolean(avatarContainer?.classList.contains("member-avatar-vip"));
  const [avatarImg, ribbonIconImg] = await Promise.all([
    loadSvgElementAsImage(cardElement?.querySelector<SVGSVGElement>(".mobile-identity-avatar svg") ?? null, "#e2e8f0"),
    loadSvgElementAsImage(cardElement?.querySelector<SVGSVGElement>(".mobile-identity-ribbon svg") ?? null, ribbonColor),
  ]);

  const scale = 2;
  const cardW = 440;
  const cardH = 312;
  const padX = 32;
  const padTop = 64;
  const padBottom = 36;
  const totalW = cardW + padX * 2;
  const totalH = padTop + cardH + padBottom;
  const cardX = padX;
  const cardY = padTop;
  const centerX = cardX + cardW / 2;

  const canvas = document.createElement("canvas");
  canvas.width = totalW * scale;
  canvas.height = totalH * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法生成身份卡图片");
  ctx.scale(scale, scale);

  // 1. 圆角卡片主体与投影（保留完整视觉，不含关闭 X 与保存按钮）
  ctx.save();
  ctx.shadowColor = "rgba(7, 7, 12, 0.36)";
  ctx.shadowBlur = 26;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 12;
  roundedRectPath(ctx, cardX, cardY, cardW, cardH, 24);
  const bgGradient = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
  bgGradient.addColorStop(0, "#211f2b");
  bgGradient.addColorStop(0.7, "#302d46");
  bgGradient.addColorStop(1, "#4a4238");
  ctx.fillStyle = bgGradient;
  ctx.fill();
  ctx.restore();

  // 2. 卡片内裁切层：右下角暖光晕 + 三枚装饰彩纸
  ctx.save();
  roundedRectPath(ctx, cardX, cardY, cardW, cardH, 24);
  ctx.clip();

  const glowX = cardX + cardW - 42;
  const glowY = cardY + cardH - 4;
  const glow = ctx.createRadialGradient(glowX, glowY, 6, glowX, glowY, 150);
  glow.addColorStop(0, isSuperAdmin ? "rgba(169, 164, 255, 0.32)" : "rgba(215, 169, 76, 0.35)");
  glow.addColorStop(0.72, "rgba(215, 169, 76, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(cardX, cardY, cardW, cardH);

  const confettiItems = [
    { x: cardX + cardW * 0.16 + 7, y: cardY + 44 + 3, angle: -28, color: "#5bd4d5" },
    { x: cardX + cardW * 0.81 - 7, y: cardY + 68 + 3, angle: 35, color: "#f5cc68" },
    { x: cardX + cardW * 0.09 + 7, y: cardY + 150 + 3, angle: 42, color: "#f5cc68" },
  ];
  for (const item of confettiItems) {
    ctx.save();
    ctx.translate(item.x, item.y);
    ctx.rotate((item.angle * Math.PI) / 180);
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = item.color;
    roundedRectPath(ctx, -7, -3, 14, 6, 3);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  // 3. 卡片细描边与顶部高光
  ctx.save();
  roundedRectPath(ctx, cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1, 23.5);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  // 4. 顶部悬浮头像（突出在卡片上沿，含外层金边与可选 VIP 彩环）
  const avatarCy = cardY;
  const outerRadius = 44;
  const innerRadius = 39;

  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.38)";
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 5;
  ctx.beginPath();
  ctx.arc(centerX, avatarCy, outerRadius, 0, Math.PI * 2);
  ctx.fillStyle = "#302d46";
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(centerX, avatarCy, outerRadius - 1.5, 0, Math.PI * 2);
  ctx.strokeStyle = "#f2cb73";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();

  if (hasVipRing) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(centerX, avatarCy, innerRadius + 2, 0, Math.PI * 2);
    if (typeof ctx.createConicGradient === "function") {
      const conic = ctx.createConicGradient(-Math.PI / 2, centerX, avatarCy);
      conic.addColorStop(0, "#f4bd4f");
      conic.addColorStop(0.2, "#f47d69");
      conic.addColorStop(0.4, "#bd72ec");
      conic.addColorStop(0.6, "#638bfa");
      conic.addColorStop(0.8, "#54c9a1");
      conic.addColorStop(1, "#f4bd4f");
      ctx.strokeStyle = conic;
    } else {
      ctx.strokeStyle = "#f4bd4f";
    }
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(centerX, avatarCy, innerRadius, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = avatarBg && avatarBg !== "rgba(0, 0, 0, 0)" ? avatarBg : "#f4e3d4";
  ctx.fillRect(centerX - innerRadius, avatarCy - innerRadius, innerRadius * 2, innerRadius * 2);
  if (avatarImg) {
    const iconSize = 62;
    ctx.drawImage(avatarImg, centerX - iconSize / 2, avatarCy - iconSize / 2 + 2, iconSize, iconSize);
  }
  ctx.restore();

  // 5. 身份徽章丝带（产品体验官 / VIP 会员 / 超级管理员）
  ctx.save();
  ctx.font = `600 13px ${CARD_FONT_FAMILY}`;
  const labelWidth = ctx.measureText(info.label).width;
  const iconSize = 13;
  const iconGap = 5;
  const ribbonW = Math.ceil(labelWidth + iconSize + iconGap + 24);
  const ribbonH = 28;
  const ribbonX = centerX - ribbonW / 2;
  const ribbonY = cardY + 44;

  roundedRectPath(ctx, ribbonX, ribbonY, ribbonW, ribbonH, 7);
  const ribbonGrad = ctx.createLinearGradient(ribbonX, ribbonY, ribbonX + ribbonW, ribbonY + ribbonH);
  if (isSuperAdmin) {
    ribbonGrad.addColorStop(0, "#49436c");
    ribbonGrad.addColorStop(1, "#302d46");
  } else {
    ribbonGrad.addColorStop(0, "#66552d");
    ribbonGrad.addColorStop(1, "#3d3528");
  }
  ctx.fillStyle = ribbonGrad;
  ctx.fill();
  ctx.strokeStyle = isSuperAdmin ? "rgba(181, 176, 255, 0.35)" : "rgba(249, 223, 155, 0.42)";
  ctx.lineWidth = 1;
  ctx.stroke();

  const contentStartX = centerX - (iconSize + iconGap + labelWidth) / 2;
  if (ribbonIconImg) {
    ctx.drawImage(ribbonIconImg, contentStartX, ribbonY + (ribbonH - iconSize) / 2, iconSize, iconSize);
  }
  ctx.fillStyle = ribbonColor;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(info.label, contentStartX + iconSize + iconGap, ribbonY + ribbonH / 2 + 0.5);
  ctx.restore();

  // 6. 品牌标识、昵称、寄语、会员 ID 与加入日期
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  ctx.fillStyle = "#c5c0d2";
  ctx.font = `600 12px ${CARD_FONT_FAMILY}`;
  drawSpacedText(ctx, "CLOUDHUB · MEMBER", centerX, cardY + 122, 2);

  ctx.fillStyle = "#ffffff";
  ctx.font = `700 30px ${CARD_FONT_FAMILY}`;
  ctx.fillText(displayName, centerX, cardY + 166, cardW - 56);

  ctx.fillStyle = "#dedbe5";
  ctx.font = `400 16px ${CARD_FONT_FAMILY}`;
  ctx.fillText(subtitle, centerX, cardY + 210, cardW - 56);

  ctx.fillStyle = "#c5c0d2";
  ctx.font = `400 14px ${CARD_FONT_FAMILY}`;
  ctx.fillText(metaText, centerX, cardY + 248, cardW - 56);
  ctx.restore();

  const fileName = `云枢工具箱-${info.label}.png`;
  if (runningInTauri && !runningOnPhone) {
    const dataUrl = canvas.toDataURL("image/png");
    const savedPath = await memberClient.saveIdentityCardPng(fileName, dataUrl);
    return `已保存到桌面：${savedPath}`;
  }

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(value => (value ? resolve(value) : reject(new Error("身份卡图片生成失败"))), "image/png"),
  );
  const file = new File([blob], fileName, { type: "image/png" });
  if (navigator.share && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file], title: info.label });
    return "";
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return `已开始下载：${file.name}`;
}

export function MobileMemberIdentityDialog({ member, identity, onClose, desktop = false }: { member: Member; identity: MemberIdentityKind; onClose: () => void; desktop?: boolean }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");
  const cardRef = useRef<HTMLElement | null>(null);
  const info = identityInfo[identity];
  const Icon = info.icon;
  const saveButtonText = desktop || (runningInTauri && !runningOnPhone) ? "保存到桌面" : "保存到相册";

  async function save() {
    setSaving(true);
    setError("");
    setSavedNotice("");
    try {
      const notice = await saveIdentityCard(member, identity, cardRef.current);
      if (notice) setSavedNotice(notice);
    }
    catch (reason) { if (!(reason instanceof DOMException && reason.name === "AbortError")) setError(reason instanceof Error ? reason.message : "保存失败，请重试"); }
    finally { setSaving(false); }
  }

  return <SharedDialog title={info.label} subtitle="你的专属身份标识" size="small" showResize={false} detachable={false} className={`mobile-member-identity-dialog${desktop ? " member-identity-desktop" : ""}`} onClose={onClose}>
    <section ref={cardRef} className={`mobile-identity-card is-${identity}`} aria-label={`${info.label}身份卡`}>
      <span className="mobile-identity-confetti is-one" aria-hidden="true" />
      <span className="mobile-identity-confetti is-two" aria-hidden="true" />
      <span className="mobile-identity-confetti is-three" aria-hidden="true" />
      <span className="mobile-identity-avatar"><MemberAvatar member={member} size={58} /></span>
      <span className={`mobile-identity-ribbon is-${identity}`}><Icon size={13} aria-hidden="true" />{info.label}</span>
      <small className="mobile-identity-brand">CLOUDHUB · MEMBER</small>
      <h3>{member.nickname?.trim() || member.email}</h3>
      <p>{identity === "vip" && !member.is_vip ? "VIP 权益暂未开通" : info.subtitle}</p>
      <time>会员 ID · {member.id} &nbsp;·&nbsp; 加入日期 · {member.created_at.slice(0, 10)}</time>
      {error && <p className="mobile-identity-card-error" role="alert">{error}</p>}
      {savedNotice && <p className="mobile-identity-card-success" role="status">{savedNotice}</p>}
      <button type="button" className="mobile-identity-save" disabled={saving} onClick={() => void save()}>{saving ? "正在保存…" : saveButtonText}</button>
    </section>
  </SharedDialog>;
}
