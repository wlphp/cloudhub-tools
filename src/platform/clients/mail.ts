import { runningInTauri, runningOnPhone } from "../api";
import { nativeOnly } from "./base";

const useNativeMail = runningInTauri && !runningOnPhone;

export type MailAccount = { id: string; name: string; email: string; username: string; imapHost: string; imapPort: number; smtpHost: string; smtpPort: number; smtpSecurity: "tls" | "starttls" };
export type MailSummary = { uid: number; subject: string; from: string; date: string; unread: boolean; size: number };
export type MailListing = { validity: number; total: number; messages: MailSummary[] };
export type MailMessage = { subject: string; from: string; to: string; date: string; body: string; attachments: { index: number; name: string; size: number }[] };
export type MailDraft = { to: string; subject: string; body: string; attachments: { name: string; data: string }[] };
export type MailTransferPreview = { token: string; accounts: Array<{ index: number; name: string; email: string; username: string }> };

// 浏览器与手机端预览专用隔离内存数据（不连接真实邮箱、不保存真实授权码）
let previewMailAccounts: MailAccount[] = [
  {
    id: "preview-mail-1",
    name: "调试演示邮箱",
    email: "demo@example.invalid",
    username: "demo@example.invalid",
    imapHost: "imap.example.invalid",
    imapPort: 993,
    smtpHost: "smtp.example.invalid",
    smtpPort: 465,
    smtpSecurity: "tls",
  },
];
const previewMessages: Array<MailSummary & { body: string; to: string; folder: string }> = [
  {
    uid: 101,
    folder: "INBOX",
    subject: "【调试示例】CloudHub 验证码 482916",
    from: "CloudHub Demo <noreply@example.invalid>",
    to: "demo@example.invalid",
    date: "2026-12-20 10:30",
    unread: true,
    size: 512,
    body: "这是一封浏览器预览专用示例邮件，仅用于调试邮件列表、正文阅读与验证码提取交互。\n\n验证码：482916（10 分钟内有效）\n\n未连接任何真实 IMAP/SMTP 服务器。",
  },
  {
    uid: 102,
    folder: "INBOX",
    subject: "【调试示例】欢迎测试邮件管理界面",
    from: "Ops Team <ops@example.invalid>",
    to: "demo@example.invalid",
    date: "2026-12-19 18:12",
    unread: false,
    size: 384,
    body: "你可以在这里测试新增/编辑/删除邮箱、切换文件夹、搜索主题、写邮件与回复等交互流程。",
  },
];

export const mailClient = {
  accounts: async (): Promise<MailAccount[]> =>
    useNativeMail ? nativeOnly<MailAccount[]>("mail_accounts") : [...previewMailAccounts],
  reveal: async (id: string): Promise<string> =>
    useNativeMail ? nativeOnly<string>("mail_reveal_secret", { id }) : "(本地调试占位，不保存真实授权码)",
  save: async (input: MailAccount & { password: string }): Promise<MailAccount> => {
    if (useNativeMail) return nativeOnly<MailAccount>("mail_save", { input });
    const next: MailAccount = {
      id: input.id || `preview-mail-${Date.now()}`,
      name: input.name,
      email: input.email,
      username: input.username,
      imapHost: input.imapHost,
      imapPort: input.imapPort,
      smtpHost: input.smtpHost,
      smtpPort: input.smtpPort,
      smtpSecurity: input.smtpSecurity,
    };
    previewMailAccounts = [...previewMailAccounts.filter(item => item.id !== next.id), next];
    return next;
  },
  remove: async (id: string): Promise<void> => {
    if (useNativeMail) return nativeOnly<void>("mail_remove", { id });
    previewMailAccounts = previewMailAccounts.filter(item => item.id !== id);
  },
  test: async (id: string): Promise<{ imap: boolean; smtp: boolean; imapError?: string | null; smtpError?: string | null }> => {
    if (useNativeMail) return nativeOnly("mail_test", { id });
    return { imap: true, smtp: true, imapError: null, smtpError: null };
  },
  folders: async (id: string): Promise<string[]> =>
    useNativeMail ? nativeOnly<string[]>("mail_folders", { id }) : ["INBOX", "Sent", "Drafts"],
  list: async (id: string, folder: string): Promise<MailListing> => {
    if (useNativeMail) return nativeOnly<MailListing>("mail_list", { id, folder });
    const items = previewMessages.filter(item => item.folder === folder).map(({ uid, subject, from, date, unread, size }) => ({ uid, subject, from, date, unread, size }));
    return { validity: 1, total: items.length, messages: items };
  },
  read: async (id: string, folder: string, validity: number, uid: number): Promise<MailMessage> => {
    if (useNativeMail) return nativeOnly<MailMessage>("mail_read", { id, folder, validity, uid });
    const hit = previewMessages.find(item => item.uid === uid);
    if (!hit) throw new Error("未找到示例邮件");
    hit.unread = false;
    return { subject: hit.subject, from: hit.from, to: hit.to, date: hit.date, body: hit.body, attachments: [] };
  },
  attachment: async (id: string, folder: string, validity: number, uid: number, index: number): Promise<boolean> =>
    useNativeMail ? nativeOnly<boolean>("mail_attachment", { id, folder, validity, uid, index }) : false,
  send: async (id: string, draft: MailDraft): Promise<void> => {
    if (useNativeMail) return nativeOnly<void>("mail_send", { id, draft });
    previewMessages.unshift({
      uid: Date.now(),
      folder: "Sent",
      subject: `【调试已发】${draft.subject}`,
      from: previewMailAccounts.find(a => a.id === id)?.email || "demo@example.invalid",
      to: draft.to,
      date: new Date().toLocaleString(),
      unread: false,
      size: draft.body.length,
      body: draft.body,
    });
  },
  prepareImport: async (): Promise<MailTransferPreview | null> =>
    useNativeMail ? nativeOnly<MailTransferPreview | null>("mail_prepare_import") : null,
  importSelected: async (token: string, indices: number[]): Promise<{ imported: number; skipped: number }> =>
    useNativeMail ? nativeOnly<{ imported: number; skipped: number }>("mail_import_selected", { token, indices }) : { imported: 0, skipped: 0 },
  exportSelected: async (ids: string[], acknowledgePlain: boolean): Promise<boolean> =>
    useNativeMail ? nativeOnly<boolean>("mail_export_selected", { ids, acknowledgePlain }) : false,
};
