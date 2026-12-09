import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
} from "react";
import { Check, ChevronDown } from "lucide-react";

type Props = InputHTMLAttributes<HTMLInputElement> & { groups: readonly string[] };

export function GroupNameInput({
  groups,
  list: _list,
  value,
  defaultValue,
  onChange,
  onFocus,
  onBlur,
  onKeyDown,
  disabled,
  readOnly,
  className,
  placeholder = "选择已有分组或输入新分组",
  ...props
}: Props) {
  const id = useId();
  const listboxId = `group-combobox-${id}`;
  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = useState(() =>
    defaultValue !== undefined && defaultValue !== null ? String(defaultValue) : ""
  );
  const currentValue = isControlled ? String(value ?? "") : internalValue;

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [placement, setPlacement] = useState<"bottom" | "top">("bottom");

  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const options = useMemo(
    () =>
      [...new Set(groups.map((group) => group.trim()).filter((group) => group && group !== "未分组"))],
    [groups]
  );

  const filtered = useMemo(() => {
    const query = currentValue.trim().toLowerCase();
    if (!query) return options;
    const matched = options.filter((item) => item.toLowerCase().includes(query));
    return matched.length > 0 ? matched : options;
  }, [options, currentValue]);

  useEffect(() => {
    if (!open) return;
    const rect = wrapRef.current?.getBoundingClientRect();
    if (rect) {
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      setPlacement(spaceBelow < 220 && spaceAbove > spaceBelow ? "top" : "bottom");
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !wrapRef.current?.contains(target)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [open]);

  const emitChange = (nextValue: string) => {
    if (!isControlled) {
      setInternalValue(nextValue);
    }
    if (onChange) {
      const syntheticEvent = {
        target: { value: nextValue, name: props.name },
        currentTarget: { value: nextValue, name: props.name },
      } as ChangeEvent<HTMLInputElement>;
      onChange(syntheticEvent);
    }
  };

  const selectOption = (option: string) => {
    emitChange(option);
    setOpen(false);
    setActiveIndex(-1);
    inputRef.current?.focus();
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      if (options.length > 0 && !disabled && !readOnly) {
        event.preventDefault();
        setOpen(true);
        setActiveIndex(0);
      }
      return;
    }
    if (!open) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1 < filtered.length ? prev + 1 : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 >= 0 ? prev - 1 : filtered.length - 1));
    } else if (event.key === "Enter" && activeIndex >= 0 && filtered[activeIndex]) {
      event.preventDefault();
      selectOption(filtered[activeIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  const canOpen = !disabled && !readOnly && options.length > 0;

  return (
    <div
      ref={wrapRef}
      className={`group-combobox${open ? " is-open" : ""}${className ? ` ${className}` : ""}`}
    >
      <input
        ref={inputRef}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-autocomplete="list"
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        value={currentValue}
        onFocus={(event) => {
          onFocus?.(event);
          if (canOpen) setOpen(true);
        }}
        onBlur={(event) => {
          onBlur?.(event);
        }}
        onChange={(event) => {
          const next = event.target.value;
          if (!isControlled) setInternalValue(next);
          onChange?.(event);
          if (canOpen && !open) setOpen(true);
          setActiveIndex(-1);
        }}
        onKeyDown={handleInputKeyDown}
        {...props}
      />
      {options.length > 0 && (
        <button
          type="button"
          tabIndex={-1}
          className="group-combobox-toggle"
          disabled={disabled || readOnly}
          aria-label={open ? "收起选项" : "展开选项"}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!canOpen) return;
            setOpen((prev) => !prev);
            inputRef.current?.focus();
          }}
        >
          <ChevronDown size={14} />
        </button>
      )}
      {open && filtered.length > 0 && (
        <div
          id={listboxId}
          role="listbox"
          className={`group-combobox-menu is-${placement}`}
        >
          {filtered.map((option, index) => {
            const selected = option === currentValue.trim();
            const active = index === activeIndex;
            return (
              <button
                key={option}
                type="button"
                role="option"
                aria-selected={selected}
                className={`group-combobox-option${selected ? " is-selected" : ""}${active ? " is-active" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => selectOption(option)}
              >
                <span className="group-combobox-option-label">{option}</span>
                {selected && <Check size={13} className="group-combobox-option-check" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
