import { memo, useEffect, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { TERMINAL_DEFAULT_FONT_SIZE, TERMINAL_FONT_SIZE_PRESETS } from "./terminalEnhancements";

export const TerminalFontSizeControl = memo(function TerminalFontSizeControl({
  initialSize,
  onRegisterSync,
  onChangeSize,
  onStepSize,
}: {
  initialSize: number;
  onRegisterSync: (fn: ((size: number) => void) | null) => void;
  onChangeSize: (size: number) => void;
  onStepSize: (delta: number) => void;
}) {
  const [size, setSize] = useState<number>(initialSize);

  useEffect(() => {
    onRegisterSync(setSize);
    return () => onRegisterSync(null);
  }, [onRegisterSync]);

  return (
    <span
      className="ssh-terminal-font-controls"
      title={`调整终端字号（默认 ${TERMINAL_DEFAULT_FONT_SIZE}px，自动记住上次设置；也可按住 Ctrl + 滚轮缩放）`}
    >
      <button
        type="button"
        className="ssh-terminal-font-btn"
        aria-label="缩小终端字号"
        onClick={() => onStepSize(-1)}
      >
        <Minus size={11} />
      </button>
      <select
        className="ssh-terminal-font-select"
        aria-label="选择终端字号"
        value={size}
        onChange={(event) => onChangeSize(Number(event.target.value))}
      >
        {TERMINAL_FONT_SIZE_PRESETS.map((preset) => (
          <option key={preset} value={preset}>
            {preset}
          </option>
        ))}
        {!TERMINAL_FONT_SIZE_PRESETS.includes(size as (typeof TERMINAL_FONT_SIZE_PRESETS)[number]) && (
          <option value={size}>{size}</option>
        )}
      </select>
      <button
        type="button"
        className="ssh-terminal-font-btn"
        aria-label="放大终端字号"
        onClick={() => onStepSize(1)}
      >
        <Plus size={11} />
      </button>
    </span>
  );
});
