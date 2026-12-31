"use client";

import { Fragment, useId, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover } from "radix-ui";
import { cn } from "@open-deltat/shared/utils";
import { findTyped } from "../../lib/find-typed";

// One thing picked from a list: a time, a length, a unit. The browser's own select cannot be styled,
// and a day of quarter hours in it is a list of 96. Here times stand four to a row, an hour each.

export interface PickerOption<T extends string | number> {
  readonly value: T;
  readonly label: string;
  /** Which of the four columns it is in, from 0. Without one it has the row to itself. */
  readonly column?: number;
  /** Said once above the first option that has it. */
  readonly group?: string;
}

const COLUMNS = ["col-start-1", "col-start-2", "col-start-3", "col-start-4"] as const;
/** Typing goes on for this long, then a key begins a new word. */
const TYPING_MS = 900;

export function Picker<T extends string | number>({
  value,
  options,
  onChange,
  bare = false,
  disabled,
  className,
  ...labels
}: {
  value: T;
  options: readonly PickerOption<T>[];
  onChange: (value: T) => void;
  /** Without a border and an arrow, for a value inside a control of its own. */
  bare?: boolean;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const typed = useRef({ text: "", at: 0 });
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const chosen = options.findIndex((o) => o.value === value);
  const inColumns = options.some((o) => o.column !== undefined);
  const optionId = (i: number) => `${listId}-${i}`;

  const goTo = (i: number, block: ScrollLogicalPosition = "nearest") => {
    setActive(i);
    list.current?.children.namedItem(optionId(i))?.scrollIntoView({ block });
  };
  const show = (next: boolean) => {
    typed.current = { text: "", at: 0 };
    if (next) setActive(Math.max(0, chosen));
    setOpen(next);
  };
  const pick = (i: number) => {
    const option = options[i];
    show(false);
    if (option && option.value !== value) onChange(option.value);
  };
  /** The next option in the same column, or by itself in its row. */
  const rowFrom = (step: 1 | -1) => {
    const column = options[active]?.column;
    for (let i = active + step; i >= 0 && i < options.length; i += step) {
      const at = options[i]?.column;
      if (at === undefined || column === undefined || at === column) return i;
    }
    return step === 1 ? options.length - 1 : 0;
  };

  /** Whether the key was a letter or number to look for. */
  const type = (e: KeyboardEvent): boolean => {
    if (e.key.length !== 1 || e.key === " " || e.metaKey || e.ctrlKey || e.altKey) return false;
    const text = e.timeStamp - typed.current.at < TYPING_MS ? typed.current.text + e.key : e.key;
    typed.current = { text, at: e.timeStamp };
    const found = findTyped(options.map((o) => o.label), text);
    if (found >= 0) goTo(found, "center");
    return true;
  };

  const onListKey = (e: KeyboardEvent) => {
    const to = {
      ArrowDown: rowFrom(1),
      ArrowUp: rowFrom(-1),
      ArrowRight: Math.min(options.length - 1, active + 1),
      ArrowLeft: Math.max(0, active - 1),
      Home: 0,
      End: options.length - 1,
    }[e.key];
    if (to !== undefined) goTo(to);
    else if (e.key === "Enter" || e.key === " ") pick(active);
    else if (!type(e)) return;
    e.preventDefault();
  };

  return (
    <Popover.Root open={open} onOpenChange={show}>
      <Popover.Trigger asChild>
        <button
          {...labels}
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          disabled={disabled}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") show(true);
            else if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
              show(true);
              type(e);
            } else return;
            e.preventDefault();
          }}
          className={cn(
            "inline-flex min-w-0 items-center text-base text-dt-ink outline-none transition-colors duration-150 disabled:opacity-40 sm:text-sm",
            bare
              ? "rounded-lg tabular-nums hover:bg-dt-sunken focus-visible:bg-dt-sunken focus-visible:ring-2 focus-visible:ring-dt-ink/60 data-[state=open]:bg-dt-sunken"
              : "h-11 justify-between gap-2 rounded-xl border border-dt-line-strong bg-dt-surface pr-3 pl-3 text-left hover:border-dt-ink-3 focus-visible:border-dt-ink focus-visible:ring-[3px] focus-visible:ring-dt-ink/20 aria-invalid:border-destructive data-[state=open]:border-dt-ink sm:h-10",
            className
          )}
        >
          <span className="truncate">{options[chosen]?.label ?? value}</span>
          {bare ? null : <ChevronDown aria-hidden className="size-4 shrink-0 text-dt-ink-3" />}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            list.current?.focus({ preventScroll: true });
            goTo(active, "center");
          }}
          className={cn(
            "z-50 flex max-h-[min(22rem,var(--radix-popover-content-available-height))] origin-(--radix-popover-content-transform-origin) flex-col overflow-hidden rounded-2xl border border-dt-line-strong bg-dt-surface shadow-dt-float",
            "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:duration-150 motion-reduce:animate-none",
            inColumns ? "w-72 max-w-[calc(100vw-1.5rem)]" : "min-w-(--radix-popover-trigger-width) max-w-[calc(100vw-1.5rem)]"
          )}
        >
          <div
            ref={list}
            id={listId}
            role="listbox"
            tabIndex={-1}
            aria-label={labels["aria-label"]}
            aria-activedescendant={optionId(active)}
            onKeyDown={onListKey}
            className={cn("relative overflow-y-auto overscroll-contain p-1.5 outline-none", inColumns && "grid grid-cols-4 gap-0.5")}
          >
            {options.map((o, i) => {
              const isChosen = i === chosen;
              const says = o.group !== undefined && o.group !== options[i - 1]?.group;
              return (
                <Fragment key={o.value}>
                  {says ? (
                    <div role="presentation" className="col-span-4 px-2.5 pt-3 pb-1 text-[13px] text-dt-ink-3">
                      {o.group}
                    </div>
                  ) : null}
                  <div
                    id={optionId(i)}
                    role="option"
                    aria-selected={isChosen}
                    onClick={() => pick(i)}
                    onPointerMove={() => i !== active && setActive(i)}
                    className={cn(
                      "flex min-h-11 cursor-pointer items-center rounded-[10px] text-base tabular-nums select-none sm:min-h-9 sm:text-sm",
                      o.column === undefined ? "col-span-4 justify-between gap-6 px-2.5" : cn("justify-center", COLUMNS[o.column]),
                      isChosen ? "bg-dt-ink font-medium text-dt-on-ink" : i === active ? "bg-dt-sunken text-dt-ink" : o.column ? "text-dt-ink-2" : "text-dt-ink",
                      isChosen && i === active && "ring-2 ring-dt-ink/25"
                    )}
                  >
                    {o.label}
                    {isChosen && o.column === undefined ? <Check aria-hidden className="size-4 shrink-0" /> : null}
                  </div>
                </Fragment>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
