import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { SharedDialog } from "../../shared/SharedDialog";
import {
  generateDevToolboxPepperArgon2Hash,
  verifyDevToolboxPepperArgon2Hash,
} from "../../platform/clients/devToolbox";

interface PepperRule {
  id: string;
  remark: string;
  pepper: string;
  separator: string;
  isDefault: boolean;
  updatedAt: number;
}

const PEPPER_RULES_STORAGE_KEY = "dev-toolbox-pepper-rules-v1";
const PEPPER_SELECTED_RULE_KEY = "dev-toolbox-pepper-selected-rule-v1";

function randomHex64() {
  const bytes = new Uint8Array(32);
  if (typeof window !== "undefined" && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function loadPepperRules(): PepperRule[] {
  try {
    const raw = window.localStorage.getItem(PEPPER_RULES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PepperRule[]) : [];
  } catch {
    return [];
  }
}

function savePepperRules(rules: PepperRule[]) {
  try {
    window.localStorage.setItem(PEPPER_RULES_STORAGE_KEY, JSON.stringify(rules));
  } catch {
    // 忽略本地存储写入异常
  }
}

function maskPepper(pepper: string) {
  if (!pepper) return "未配置";
  if (pepper.length <= 12) return pepper;
  return `${pepper.slice(0, 6)}...${pepper.slice(-6)}`;
}

export function DevToolboxPepperArgon2Section({
  onToast,
}: {
  onToast?: (notice: { message: string; tone?: "success" | "error" | "info" }) => void;
}) {
  const [rules, setRules] = useState<PepperRule[]>(() => loadPepperRules());
  const [selectedRuleId, setSelectedRuleId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(PEPPER_SELECTED_RULE_KEY) || "";
    } catch {
      return "";
    }
  });

  // 规则管理弹窗状态
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [ruleSearch, setRuleSearch] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [formId, setFormId] = useState<string | null>(null);
  const [formRemark, setFormRemark] = useState("");
  const [formPepper, setFormPepper] = useState("");
  const [formSeparator, setFormSeparator] = useState("|");
  const [formIsDefault, setFormIsDefault] = useState(false);

  // 生成哈希区
  const [genCardNo, setGenCardNo] = useState("");
  const [genPassword, setGenPassword] = useState("");
  const [genMixedHex, setGenMixedHex] = useState("");
  const [genHash, setGenHash] = useState("");
  const [genBusy, setGenBusy] = useState(false);

  // 验证哈希区
  const [verifyCardNo, setVerifyCardNo] = useState("");
  const [verifyPassword, setVerifyPassword] = useState("");
  const [verifyHash, setVerifyHash] = useState("");
  const [verifyMixedHex, setVerifyMixedHex] = useState("");
  const [verifyResult, setVerifyResult] = useState<{ valid: boolean; detail: string } | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);

  const [errorText, setErrorText] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const [securityGuideOpen, setSecurityGuideOpen] = useState(false);

  useEffect(() => {
    if (rules.length === 0) {
      if (selectedRuleId) setSelectedRuleId("");
      return;
    }
    if (!rules.some((r) => r.id === selectedRuleId)) {
      const def = rules.find((r) => r.isDefault) || rules[0];
      setSelectedRuleId(def.id);
      try {
        window.localStorage.setItem(PEPPER_SELECTED_RULE_KEY, def.id);
      } catch {
        // ignore
      }
    }
  }, [rules, selectedRuleId]);

  const currentRule = useMemo(
    () => rules.find((r) => r.id === selectedRuleId) || null,
    [rules, selectedRuleId],
  );

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (r) =>
        r.remark.toLowerCase().includes(q) ||
        r.pepper.toLowerCase().includes(q) ||
        r.separator.toLowerCase().includes(q),
    );
  }, [rules, ruleSearch]);

  function handleSelectRule(id: string) {
    setSelectedRuleId(id);
    try {
      window.localStorage.setItem(PEPPER_SELECTED_RULE_KEY, id);
    } catch {
      // ignore
    }
  }

  function openCreateForm() {
    setFormId(null);
    setFormRemark("");
    setFormPepper(randomHex64());
    setFormSeparator("|");
    setFormIsDefault(rules.length === 0);
    setFormOpen(true);
  }

  function openEditForm(item: PepperRule) {
    setFormId(item.id);
    setFormRemark(item.remark);
    setFormPepper(item.pepper);
    setFormSeparator(item.separator);
    setFormIsDefault(item.isDefault);
    setFormOpen(true);
  }

  function handleSaveRule(e: FormEvent) {
    e.preventDefault();
    const remark = formRemark.trim();
    const pepper = formPepper.trim();
    if (!remark) {
      onToast?.({ tone: "error", message: "请填写规则备注" });
      return;
    }
    if (!pepper) {
      onToast?.({ tone: "error", message: "请填写或生成 Pepper 密钥" });
      return;
    }

    const id = formId || `pepper_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const nextRule: PepperRule = {
      id,
      remark,
      pepper,
      separator: formSeparator || "|",
      isDefault: formIsDefault,
      updatedAt: Date.now(),
    };

    let nextRules = formId
      ? rules.map((r) => (r.id === formId ? nextRule : r))
      : [nextRule, ...rules];

    if (nextRule.isDefault) {
      nextRules = nextRules.map((r) => ({ ...r, isDefault: r.id === id }));
    }

    setRules(nextRules);
    savePepperRules(nextRules);
    handleSelectRule(id);
    setFormOpen(false);
    onToast?.({ tone: "success", message: formId ? "已更新 Pepper 规则" : "已新增 Pepper 规则" });
  }

  function handleSetDefaultRule(id: string) {
    const nextRules = rules.map((r) => ({ ...r, isDefault: r.id === id }));
    setRules(nextRules);
    savePepperRules(nextRules);
    onToast?.({ tone: "success", message: "已设为默认规则" });
  }

  function handleDeleteRule(id: string) {
    const nextRules = rules.filter((r) => r.id !== id);
    setRules(nextRules);
    savePepperRules(nextRules);
    onToast?.({ tone: "success", message: "已删除 Pepper 规则" });
  }

  async function copyText(text: string, id: string) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? "" : prev));
      }, 1500);
    } catch {
      setErrorText("复制到剪贴板失败");
    }
  }

  async function handleGenerate() {
    setErrorText("");
    if (!currentRule) {
      setErrorText("请先在「规则管理」中新增并选择一条 Pepper 规则");
      return;
    }
    setGenBusy(true);
    try {
      const result = await generateDevToolboxPepperArgon2Hash({
        cardNo: genCardNo,
        password: genPassword,
        pepper: currentRule.pepper,
        separator: currentRule.separator,
      });
      setGenMixedHex(result.mixedHex);
      setGenHash(result.hash);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setGenBusy(false);
    }
  }

  async function handleVerify() {
    setErrorText("");
    setVerifyResult(null);
    if (!currentRule) {
      setErrorText("请先在「规则管理」中新增并选择一条 Pepper 规则");
      return;
    }
    if (!verifyHash.trim()) {
      setErrorText("请填写待验证的 Argon2id 哈希");
      return;
    }
    setVerifyBusy(true);
    try {
      const result = await verifyDevToolboxPepperArgon2Hash({
        cardNo: verifyCardNo,
        password: verifyPassword,
        pepper: currentRule.pepper,
        hash: verifyHash,
        separator: currentRule.separator,
      });
      setVerifyMixedHex(result.mixedHex);
      setVerifyResult({ valid: result.valid, detail: result.detail });
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifyBusy(false);
    }
  }

  function handleFillVerifyFromGenerated() {
    setVerifyCardNo(genCardNo);
    setVerifyPassword(genPassword);
    setVerifyHash(genHash);
    setVerifyMixedHex("");
    setVerifyResult(null);
  }

  return (
    <div className="dev-toolbox-panel dev-toolbox-work-panel">
      <div className="dev-toolbox-toolbar">
        <div className="dev-toolbox-field-inline is-grow">
          <label htmlFor="pepper-rule-select">当前规则</label>
          <select
            id="pepper-rule-select"
            value={selectedRuleId}
            onChange={(e) => handleSelectRule(e.target.value)}
            disabled={rules.length === 0}
          >
            {rules.length === 0 ? (
              <option value="">暂无规则，请先新增</option>
            ) : (
              rules.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.remark}（分隔符: {item.separator} · Pepper: {maskPepper(item.pepper)}）
                  {item.isDefault ? " [默认]" : ""}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="dev-toolbox-toolbar-actions">
          <button
            type="button"
            className="dev-toolbox-btn"
            onClick={() => setRuleModalOpen(true)}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>规则管理（{rules.length}）</span>
          </button>
        </div>
      </div>

      {errorText ? (
        <div className="dev-toolbox-status is-error" role="alert">
          <span>{errorText}</span>
        </div>
      ) : null}

      <div className="dev-toolbox-workspace">
        {/* 左侧：生成哈希 */}
        <div className="dev-toolbox-io-box">
          <div className="dev-toolbox-io-head">
            <span>1. 生成哈希（HMAC-SHA256 + Argon2id）</span>
            <div className="dev-toolbox-io-actions">
              {genHash ? (
                <button
                  type="button"
                  className="dev-toolbox-link-btn"
                  onClick={handleFillVerifyFromGenerated}
                >
                  <ArrowRight size={13} aria-hidden="true" />
                  <span>填入右侧验证</span>
                </button>
              ) : null}
              <button
                type="button"
                className="dev-toolbox-btn is-primary"
                disabled={genBusy}
                onClick={() => void handleGenerate()}
              >
                <RefreshCw size={14} aria-hidden="true" />
                <span>{genBusy ? "计算中..." : "生成哈希"}</span>
              </button>
            </div>
          </div>

          <div className="dev-toolbox-io-body">
            <div className="dev-toolbox-form-row">
              <div className="dev-toolbox-form-field">
                <label htmlFor="pepper-gen-card">卡号 / 业务标识</label>
                <input
                  id="pepper-gen-card"
                  type="text"
                  className="is-mono"
                  placeholder="例如：GC20260001"
                  value={genCardNo}
                  onChange={(e) => setGenCardNo(e.target.value)}
                />
              </div>
              <div className="dev-toolbox-form-field">
                <label htmlFor="pepper-gen-pwd">明文密码</label>
                <input
                  id="pepper-gen-pwd"
                  type="text"
                  className="is-mono"
                  placeholder="例如：123456"
                  value={genPassword}
                  onChange={(e) => setGenPassword(e.target.value)}
                />
              </div>
            </div>

            <div className="dev-toolbox-form-field">
              <div className="dev-toolbox-field-head">
                <label htmlFor="pepper-gen-mixed">HMAC-SHA256 中间值（$mixed）</label>
                <button
                  type="button"
                  className="dev-toolbox-link-btn"
                  disabled={!genMixedHex}
                  onClick={() => void copyText(genMixedHex, "gen-mixed")}
                >
                  {copiedId === "gen-mixed" ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedId === "gen-mixed" ? "已复制" : "复制"}</span>
                </button>
              </div>
              <input
                id="pepper-gen-mixed"
                type="text"
                readOnly
                className="is-mono"
                placeholder="hash_hmac('sha256', cardNo + sep + password, pepper)"
                value={genMixedHex}
              />
            </div>

            <div className="dev-toolbox-form-field is-grow">
              <div className="dev-toolbox-field-head">
                <label htmlFor="pepper-gen-hash">Argon2id 最终哈希（$pwdHash）</label>
                <button
                  type="button"
                  className="dev-toolbox-link-btn"
                  disabled={!genHash}
                  onClick={() => void copyText(genHash, "gen-hash")}
                >
                  {copiedId === "gen-hash" ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedId === "gen-hash" ? "已复制" : "复制"}</span>
                </button>
              </div>
              <textarea
                id="pepper-gen-hash"
                readOnly
                className="dev-toolbox-textarea is-mono is-grow"
                placeholder="$argon2id$v=19$m=...,t=...,p=...$..."
                value={genHash}
              />
            </div>
          </div>
        </div>

        {/* 右侧：验证哈希 */}
        <div className="dev-toolbox-io-box">
          <div className="dev-toolbox-io-head">
            <span>2. 验证哈希（password_verify）</span>
            <div className="dev-toolbox-io-actions">
              <button
                type="button"
                className="dev-toolbox-btn is-primary"
                disabled={verifyBusy}
                onClick={() => void handleVerify()}
              >
                <ShieldCheck size={14} aria-hidden="true" />
                <span>{verifyBusy ? "验证中..." : "执行验证"}</span>
              </button>
            </div>
          </div>

          <div className="dev-toolbox-io-body">
            <div className="dev-toolbox-form-row">
              <div className="dev-toolbox-form-field">
                <label htmlFor="pepper-verify-card">卡号 / 业务标识</label>
                <input
                  id="pepper-verify-card"
                  type="text"
                  className="is-mono"
                  placeholder="例如：GC20260001"
                  value={verifyCardNo}
                  onChange={(e) => setVerifyCardNo(e.target.value)}
                />
              </div>
              <div className="dev-toolbox-form-field">
                <label htmlFor="pepper-verify-pwd">待验证密码</label>
                <input
                  id="pepper-verify-pwd"
                  type="text"
                  className="is-mono"
                  placeholder="例如：123456"
                  value={verifyPassword}
                  onChange={(e) => setVerifyPassword(e.target.value)}
                />
              </div>
            </div>

            <div className="dev-toolbox-form-field is-grow">
              <label htmlFor="pepper-verify-hash">目标 Argon2id 哈希（$card['pwd_hash']）</label>
              <textarea
                id="pepper-verify-hash"
                className="dev-toolbox-textarea is-mono is-grow"
                placeholder="粘贴 $argon2id$... 哈希字符串"
                value={verifyHash}
                onChange={(e) => setVerifyHash(e.target.value)}
              />
            </div>

            {verifyResult ? (
              <div className={`dev-toolbox-status ${verifyResult.valid ? "is-success" : "is-error"}`}>
                <span>{verifyResult.detail}</span>
              </div>
            ) : (
              <div className="dev-toolbox-status">
                <span>
                  {verifyMixedHex
                    ? `HMAC-SHA256: ${verifyMixedHex}`
                    : "点击「执行验证」后将按相同逻辑计算 HMAC-SHA256 并校验 Argon2id 哈希"}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className={`dev-toolbox-security-guide${securityGuideOpen ? " is-open" : ""}`}>
        <button
          type="button"
          className="dev-toolbox-security-guide-toggle"
          aria-expanded={securityGuideOpen}
          onClick={() => setSecurityGuideOpen((open) => !open)}
        >
          <span className="dev-toolbox-security-guide-title">
            <ShieldAlert size={14} aria-hidden="true" />
            <span>安全说明：Pepper 泄露风险评估与防护建议</span>
          </span>
          <span className="dev-toolbox-security-guide-action">
            <span>{securityGuideOpen ? "收起" : "展开查看"}</span>
            {securityGuideOpen ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          </span>
        </button>

        {securityGuideOpen ? (
          <div className="dev-toolbox-security-guide-body">
            <p className="dev-toolbox-security-guide-lead">
              Pepper 泄露不会直接把密码变成明文，而是让整套方案<strong>退化为「普通 Argon2id + 随机盐」的防护级别</strong>。实际风险取决于数据库是否同时泄露以及密码/卡密强度：
            </p>
            <div className="dev-toolbox-security-guide-grid">
              <div className="dev-toolbox-security-guide-card">
                <strong>1. 仅 Pepper 泄露，数据库未泄露（风险较低）</strong>
                <ul>
                  <li>攻击者没有数据库里的 <code>$pwdHash</code> 和卡号，单靠 Pepper 算不出任何密码，也无法直接核销或登录。</li>
                  <li>但额外防线已失效，一旦后续数据库泄露将失去保护，发现后应尽快轮换 Pepper。</li>
                </ul>
              </div>
              <div className="dev-toolbox-security-guide-card">
                <strong>2. Pepper 与数据库同时泄露（取决于密码强度）</strong>
                <ul>
                  <li><strong>强随机卡密（10～16 位字母+数字）</strong>：风险依然可控，Argon2id 内存硬限制 + 每条独立随机盐兜底，离线爆破成本极高。</li>
                  <li><strong>弱密码 / 6 位纯数字卡密（仅 100 万种组合）</strong>：<strong>风险高</strong>，攻击者可离线构造 <code>$mixed</code>，单机数分钟至数小时即可穷举单条记录。</li>
                </ul>
              </div>
            </div>
            <div className="dev-toolbox-security-guide-tips">
              <strong>工程防护建议：</strong>
              <ul>
                <li><strong>物理隔离存放</strong>：Pepper 存环境变量或独立密钥配置，不要提交到 Git，也不要与数据库备份打包在一起。</li>
                <li><strong>多版本轮换</strong>：配置保留 <code>v1</code> / <code>v2</code>，数据表增加 <code>pepper_ver</code> 字段；旧版泄露时新数据切新版，旧记录按版本号校验并按需升级。</li>
                <li><strong>提高卡密熵值</strong>：礼品卡/兑换码尽量用 8～12 位以上随机字母+数字，避免 6 位纯数字；数据库只存 <code>$pwdHash</code>（已内置随机盐与参数），<code>$mixed</code> 仅用于联调排错，无需入库。</li>
              </ul>
            </div>
          </div>
        ) : null}
      </div>

      {ruleModalOpen ? (
        <SharedDialog
          onClose={() => setRuleModalOpen(false)}
          title="Pepper 规则管理"
          subtitle="支持配置多套 GIFT_CARD_PEPPER 与拼接分隔符，快速切换使用"
          size="large"
        >
          <div className="dev-toolbox-rules-modal">
            <div className="dev-toolbox-rules-bar">
              <div className="dev-toolbox-search-box">
                <Search size={14} aria-hidden="true" />
                <input
                  type="text"
                  placeholder="搜索规则备注或 Pepper..."
                  value={ruleSearch}
                  onChange={(e) => setRuleSearch(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="dev-toolbox-btn is-primary"
                onClick={openCreateForm}
              >
                <Plus size={14} aria-hidden="true" />
                <span>新增规则</span>
              </button>
            </div>

            {filteredRules.length === 0 ? (
              <div className="dev-toolbox-empty-card">
                <p className="dev-toolbox-empty">暂无匹配的 Pepper 规则</p>
              </div>
            ) : (
              <div className="dev-toolbox-table-wrap is-modal-list">
                <table className="dev-toolbox-table">
                  <thead>
                    <tr>
                      <th>规则备注</th>
                      <th>拼接分隔符</th>
                      <th>Pepper 密钥</th>
                      <th className="is-actions">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRules.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <div className="dev-toolbox-rule-name-cell">
                            <strong>{item.remark}</strong>
                            {item.id === selectedRuleId ? (
                              <span className="dev-toolbox-badge is-current">当前使用</span>
                            ) : null}
                            {item.isDefault ? <span className="dev-toolbox-badge is-default">默认</span> : null}
                          </div>
                        </td>
                        <td className="is-mono">{item.separator}</td>
                        <td className="is-mono">{maskPepper(item.pepper)}</td>
                        <td className="is-actions">
                          <div className="dev-toolbox-row-actions">
                            {item.id !== selectedRuleId ? (
                              <button
                                type="button"
                                className="dev-toolbox-btn"
                                onClick={() => {
                                  handleSelectRule(item.id);
                                  setRuleModalOpen(false);
                                }}
                              >
                                使用
                              </button>
                            ) : null}
                            {!item.isDefault ? (
                              <button
                                type="button"
                                className="dev-toolbox-icon-btn"
                                title="设为默认"
                                onClick={() => handleSetDefaultRule(item.id)}
                              >
                                <Star size={14} />
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn"
                              title="复制 Pepper"
                              onClick={() => void copyText(item.pepper, `rule-${item.id}`)}
                            >
                              {copiedId === `rule-${item.id}` ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn"
                              title="编辑"
                              onClick={() => openEditForm(item)}
                            >
                              <Edit3 size={14} />
                            </button>
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn is-danger"
                              title="删除"
                              onClick={() => handleDeleteRule(item.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </SharedDialog>
      ) : null}

      {formOpen ? (
        <SharedDialog
          onClose={() => setFormOpen(false)}
          title={formId ? "编辑 Pepper 规则" : "新增 Pepper 规则"}
          subtitle="配置规则备注、64 位十六进制 Pepper 密钥与拼接分隔符"
          size="small"
          footer={(
            <div className="dev-toolbox-dialog-footer" style={{ alignItems: "center" }}>
              <label className="dev-toolbox-checkbox" style={{ marginRight: "auto" }}>
                <input
                  type="checkbox"
                  checked={formIsDefault}
                  onChange={(e) => setFormIsDefault(e.target.checked)}
                />
                <span>设为默认规则</span>
              </label>
              <button
                type="button"
                className="secondary"
                onClick={() => setFormOpen(false)}
              >
                取消
              </button>
              <button
                type="submit"
                form="pepper-rule-form"
                className="primary"
              >
                保存规则
              </button>
            </div>
          )}
        >
          <form id="pepper-rule-form" className="modal-form-layout" onSubmit={handleSaveRule}>
            <div className="dev-toolbox-form-row">
              <div className="dev-toolbox-form-field">
                <label htmlFor="pepper-form-remark">规则备注</label>
                <input
                  id="pepper-form-remark"
                  type="text"
                  required
                  placeholder="例如：礼品卡生产环境 / 测试环境"
                  value={formRemark}
                  onChange={(e) => setFormRemark(e.target.value)}
                />
              </div>
              <div className="dev-toolbox-form-field">
                <label htmlFor="pepper-form-sep">拼接分隔符</label>
                <input
                  id="pepper-form-sep"
                  type="text"
                  className="is-mono"
                  placeholder="默认 |"
                  value={formSeparator}
                  onChange={(e) => setFormSeparator(e.target.value)}
                />
              </div>
            </div>

            <div className="dev-toolbox-form-field">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <label htmlFor="pepper-form-secret">Pepper 密钥（GIFT_CARD_PEPPER）</label>
                <button
                  type="button"
                  className="dev-toolbox-link-btn"
                  onClick={() => setFormPepper(randomHex64())}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>随机生成 64 位</span>
                </button>
              </div>
              <input
                id="pepper-form-secret"
                type="text"
                required
                className="is-mono"
                placeholder="输入或随机生成 64 位十六进制字符串"
                value={formPepper}
                onChange={(e) => setFormPepper(e.target.value)}
              />
            </div>
          </form>
        </SharedDialog>
      ) : null}
    </div>
  );
}
