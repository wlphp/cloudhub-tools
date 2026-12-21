import { database } from "../core/database.mjs";

// Read only public metadata: never select encrypted material or provider errors.
export function listCertificateSummaries(db = database()) {
  const exists = (name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const items = exists("certificates") ? db.prepare(`SELECT id,provider,primary_domain,domains_json,status,issuer,serial_number,not_before,not_after,updated_at FROM certificates ORDER BY updated_at DESC`).all().map((row) => ({
    id: row.id, syncId: "", provider: row.provider, primaryDomain: row.primary_domain,
    domains: JSON.parse(row.domains_json), status: row.status, issuer: row.issuer,
    serialNumber: row.serial_number, notBefore: row.not_before, notAfter: row.not_after, updatedAt: row.updated_at,
  })) : [];
  if (exists("certificate_snapshots")) {
    const excluded = exists("certificate_sync_identity") ? " WHERE sync_id NOT IN (SELECT sync_id FROM certificate_sync_identity)" : "";
    for (const row of db.prepare(`SELECT rowid,metadata_json FROM certificate_snapshots${excluded}`).all()) {
      const item = JSON.parse(row.metadata_json);
      items.push({ id: -row.rowid, syncId: item.syncId, provider: item.provider, primaryDomain: item.primaryDomain,
        domains: item.domains, status: item.status, issuer: item.issuer, serialNumber: item.serialNumber,
        notBefore: item.notBefore, notAfter: item.notAfter, updatedAt: item.updatedAt });
    }
  }
  return items.sort((a,b) => b.updatedAt - a.updatedAt);
}

function panelServerIp(panelUrl) {
  if (!panelUrl) return null;
  try {
    const host = new URL(panelUrl).hostname.trim();
    return host || null;
  } catch {
    return null;
  }
}

// Read only cached site certificate metadata: never access panel keys or private keys.
export function listBaotaSiteCertificates(panelId = null, db = database()) {
  const exists = (name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  if (!exists("certificate_source_links")) return [];
  const hasPanels = exists("panel_connections");
  const normalizedPanelId = Number.isSafeInteger(panelId) && panelId > 0 ? panelId : null;
  const sql = hasPanels
    ? "SELECT l.id,l.panel_id,l.certificate_id,l.metadata_json,p.panel_url FROM certificate_source_links l LEFT JOIN panel_connections p ON p.id=l.panel_id WHERE (? IS NULL OR l.panel_id=?) ORDER BY l.panel_name,l.site_name"
    : "SELECT id,panel_id,certificate_id,metadata_json,NULL AS panel_url FROM certificate_source_links WHERE (? IS NULL OR panel_id=?) ORDER BY panel_name,site_name";
  const rows = db.prepare(sql).all(normalizedPanelId, normalizedPanelId);
  const result = [];
  for (const row of rows) {
    let site;
    try { site = JSON.parse(row.metadata_json); } catch { continue; }
    if (!site || typeof site !== "object") continue;
    site.id = row.id;
    site.panelId = row.panel_id ?? null;
    site.certificateId = row.certificate_id ?? null;
    if (!site.serverIp) site.serverIp = panelServerIp(row.panel_url);
    if (site.panelId == null) {
      site.canImport = false;
      site.canRenew = false;
      site.capabilityReason = "来源面板已移除，本地证书仍保留";
    }
    result.push(site);
  }
  return result;
}
