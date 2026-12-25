import { KeyRound } from "lucide-react";
import googleLogo from "./assets/google.svg";
import openaiLogo from "./assets/openai.svg";
import microsoftLogo from "./assets/microsoft.svg";
import oracleLogo from "./assets/oracle.svg";
import githubLogo from "./assets/github.svg";

/** Bundled brand assets: never request an icon using account or issuer data. */
export function ProviderIcon({ issuer, size = 26 }: { issuer: string; size?: number }) {
  const provider = issuer.trim().toLowerCase();
  const isGithub = ["github", "github.com", "gh"].includes(provider);
  const logo = ["google", "google.com", "gmail"].includes(provider) ? googleLogo
    : ["openai", "openai.com", "chatgpt"].includes(provider) ? openaiLogo
    : ["microsoft", "microsoft.com", "microsoft account", "azure", "azure ad", "office365", "office 365", "outlook", "live"].includes(provider) ? microsoftLogo
    : ["oracle", "oracle.com", "oracle cloud", "oci"].includes(provider) ? oracleLogo
    : isGithub ? githubLogo : null;
  const iconSize = Math.max(12, size - 2);
  return <span className={`auth-provider-icon${size <= 16 ? " is-compact" : ""}`} aria-hidden="true">
    {logo ? <img className={isGithub ? "is-github-logo" : undefined} src={logo} alt="" width={size} height={size} draggable={false} /> : <KeyRound size={iconSize} />}
  </span>;
}
