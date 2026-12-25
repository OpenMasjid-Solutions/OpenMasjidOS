// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState, type ReactElement } from 'react';
import { Tooltip } from 'radix-ui';
import { Info } from 'lucide-react';
import { pageDir } from './dir';

interface TipProps {
  text: string;
  /** One focusable element that already has a name of its own. */
  children: ReactElement;
  /** Also open on a click or a tap. Only for a trigger that does nothing else. */
  onTap?: boolean;
}

/** A tooltip, on hover and on keyboard focus. */
export function Tip({ text, children, onTap }: TipProps) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip.Provider delayDuration={300}>
      <Tooltip.Root open={open} onOpenChange={setOpen}>
        <Tooltip.Trigger
          asChild
          // Radix closes on a press. preventDefault tells it not to, so a tap can open.
          onPointerDown={onTap ? (e) => e.preventDefault() : undefined}
          onClick={
            onTap
              ? (e) => {
                  e.preventDefault();
                  setOpen(true);
                }
              : undefined
          }
          // Focus put back by a closing menu or dialog is not somebody asking for a tip.
          onFocus={(e) => {
            if (!e.currentTarget.matches(':focus-visible')) e.preventDefault();
          }}
        >
          {children}
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            className="c-tip"
            dir={pageDir()}
            sideOffset={6}
            collisionPadding={8}
            // Escape closes the topmost thing only: WindowManager listens on window too.
            onEscapeKeyDown={(e) => e.stopPropagation()}
          >
            {text}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}

/** The small "i" beside a label. A button whose name is the explanation itself. */
export function InfoTip({ text }: { text: string }) {
  return (
    <Tip text={text} onTap>
      <button type="button" className="c-info" aria-label={text}>
        <Info className="c-icon" aria-hidden />
      </button>
    </Tip>
  );
}
