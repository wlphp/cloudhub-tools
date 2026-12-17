export type PanelEditionTone = "free" | "pro" | "enterprise";

export type PanelEditionInfo = {
  ov: 0 | 1 | 2;
  label: "免费版" | "专业版" | "企业版";
  tone: PanelEditionTone;
};

/** 解析面板授权版本（0=免费版，1=专业版，2=企业版），未知时返回 null。 */
export function panelEditionInfo(summary: Record<string, unknown> | undefined | null): PanelEditionInfo | null {
  if (!summary || typeof summary !== "object") return null;
  const rawOv = summary.ov;
  const numericOv = typeof rawOv === "number" ? rawOv : typeof rawOv === "string" && rawOv.trim() !== "" ? Number(rawOv) : NaN;
  if (numericOv === 0) return { ov: 0, label: "免费版", tone: "free" };
  if (numericOv === 1) return { ov: 1, label: "专业版", tone: "pro" };
  if (numericOv === 2) return { ov: 2, label: "企业版", tone: "enterprise" };

  const edition = typeof summary.edition === "string" ? summary.edition.trim() : "";
  if (edition === "免费版") return { ov: 0, label: "免费版", tone: "free" };
  if (edition === "专业版") return { ov: 1, label: "专业版", tone: "pro" };
  if (edition === "企业版") return { ov: 2, label: "企业版", tone: "enterprise" };
  return null;
}
