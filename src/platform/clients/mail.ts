import { runningInTauri } from "../api";
import { nativeOnly } from "./base";

const useNativeMail = runningInTauri;

export type MailAccount = { id: string; name: string; email: string; username: string; imapHost: string; imapPort: number; smtpHost: string; smtpPort: number; smtpSecurity: "tls" | "starttls" };
export type MailSummary = { uid: number; subject: string; from: string; date: string; unread: boolean; size: number };
export type MailListing = { validity: number; total: number; messages: MailSummary[] };
export type MailMessage = { subject: string; from: string; to: string; date: string; body: string; attachments: { index: number; name: string; size: number }[] };
export type MailDraft = { to: string; subject: string; body: string; attachments: { name: string; data: string }[] };
export type MailTransferPreview = { token: string; accounts: Array<{ index: number; name: string; email: string; username: string }> };

export const mailClient = {
  accounts: async (): Promise<MailAccount[]> => {
    if (!useNativeMail) return [];
    try {
      return await nativeOnly<MailAccount[]>("mail_accounts");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error ?? "");
      if (/Command\s+mail_accounts\s+not\s+found/i.test(msg)) return [];
      throw error;
    }
  },
  reveal: async (id: string): Promise<string> =>
    nativeOnly<string>("mail_reveal_secret", { id }),
  save: async (input: MailAccount & { password: string }): Promise<MailAccount> =>
    nativeOnly<MailAccount>("mail_save", { input }),
  remove: async (id: string): Promise<void> =>
    nativeOnly<void>("mail_remove", { id }),
  test: async (id: string): Promise<{ imap: boolean; smtp: boolean; imapError?: string | null; smtpError?: string | null }> =>
    nativeOnly("mail_test", { id }),
  folders: async (id: string): Promise<string[]> =>
    nativeOnly<string[]>("mail_folders", { id }),
  list: async (id: string, folder: string): Promise<MailListing> =>
    nativeOnly<MailListing>("mail_list", { id, folder }),
  read: async (id: string, folder: string, validity: number, uid: number): Promise<MailMessage> =>
    nativeOnly<MailMessage>("mail_read", { id, folder, validity, uid }),
  attachment: async (id: string, folder: string, validity: number, uid: number, index: number): Promise<boolean> =>
    nativeOnly<boolean>("mail_attachment", { id, folder, validity, uid, index }),
  send: async (id: string, draft: MailDraft): Promise<void> =>
    nativeOnly<void>("mail_send", { id, draft }),
  prepareImport: async (): Promise<MailTransferPreview | null> =>
    nativeOnly<MailTransferPreview | null>("mail_prepare_import"),
  importSelected: async (token: string, indices: number[]): Promise<{ imported: number; skipped: number }> =>
    nativeOnly<{ imported: number; skipped: number }>("mail_import_selected", { token, indices }),
  exportSelected: async (ids: string[], acknowledgePlain: boolean): Promise<boolean> =>
    nativeOnly<boolean>("mail_export_selected", { ids, acknowledgePlain }),
};
