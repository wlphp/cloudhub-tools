import { useState, type CSSProperties } from "react";
import { Sparkles } from "lucide-react";
import { ProviderLogo } from "../features/cloud/ProviderLogo";

const ABOUT_MOTION_STORAGE_KEY = "cloudhub-mobile-about-motion";

type FloatingCloudSpec = {
  cloudType: string;
  x: string;
  y: string;
  size: number;
  opacity: number;
  duration: string;
  delay: string;
  variant: "a" | "b" | "c";
};

const FLOATING_CLOUDS: FloatingCloudSpec[] = [
  // Left flank
  { cloudType: "aliyun", x: "7%", y: "14%", size: 34, opacity: 0.92, duration: "6.4s", delay: "0s", variant: "a" },
  { cloudType: "tencent", x: "18%", y: "44%", size: 32, opacity: 0.88, duration: "7.2s", delay: "-1.6s", variant: "b" },
  { cloudType: "huawei", x: "8%", y: "72%", size: 30, opacity: 0.84, duration: "6.8s", delay: "-3.1s", variant: "c" },
  { cloudType: "aws", x: "25%", y: "18%", size: 26, opacity: 0.68, duration: "8.0s", delay: "-2.4s", variant: "b" },
  { cloudType: "baidu", x: "24%", y: "74%", size: 26, opacity: 0.68, duration: "7.6s", delay: "-4.2s", variant: "a" },
  // Right flank (leaving breathing room for the top-right toggle button)
  { cloudType: "volcengine", x: "82%", y: "28%", size: 32, opacity: 0.9, duration: "6.6s", delay: "-0.9s", variant: "c" },
  { cloudType: "azure", x: "73%", y: "52%", size: 32, opacity: 0.86, duration: "7.4s", delay: "-2.8s", variant: "a" },
  { cloudType: "gcp", x: "85%", y: "73%", size: 30, opacity: 0.86, duration: "6.9s", delay: "-1.3s", variant: "b" },
  { cloudType: "jdcloud", x: "71%", y: "22%", size: 26, opacity: 0.66, duration: "7.8s", delay: "-3.7s", variant: "a" },
  { cloudType: "oracle", x: "71%", y: "76%", size: 26, opacity: 0.66, duration: "8.2s", delay: "-4.8s", variant: "c" },
];

function readInitialMotion(): boolean {
  try {
    return localStorage.getItem(ABOUT_MOTION_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function MobileAboutHero({ version }: { version: string }) {
  const [motionEnabled, setMotionEnabled] = useState<boolean>(readInitialMotion);

  const toggleMotion = () => {
    setMotionEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(ABOUT_MOTION_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  return (
    <section className={`mobile-about-card${motionEnabled ? " is-motion-on" : ""}`}>
      <button
        type="button"
        className={`mobile-about-motion-toggle${motionEnabled ? " is-active" : ""}`}
        aria-pressed={motionEnabled}
        aria-label={motionEnabled ? "关闭云图标浮动动画" : "开启云图标浮动动画"}
        onClick={toggleMotion}
      >
        <Sparkles size={11} aria-hidden="true" />
        <span>{motionEnabled ? "关闭动画" : "开启动画"}</span>
      </button>

      {motionEnabled && (
        <div className="mobile-about-cloud-stage" aria-hidden="true">
          <span className="mobile-about-aura" />
          {FLOATING_CLOUDS.map((item) => {
            const style = {
              left: item.x,
              top: item.y,
              width: `${item.size}px`,
              height: `${item.size}px`,
              "--cloud-opacity": item.opacity,
              "--cloud-dur": item.duration,
              "--cloud-delay": item.delay,
            } as CSSProperties;
            return (
              <span
                key={item.cloudType}
                className={`mobile-about-cloud-orb is-variant-${item.variant}`}
                style={style}
              >
                <ProviderLogo cloudType={item.cloudType} className="mobile-about-cloud-svg" />
              </span>
            );
          })}
        </div>
      )}

      <span className="mobile-about-logo">
        <img src="/cloudhub-logo.png" alt="" />
      </span>
      <strong>云枢工具箱</strong>
      <span>本地多云资源管理</span>
      <small className="mobile-about-version">v{version}</small>
    </section>
  );
}
