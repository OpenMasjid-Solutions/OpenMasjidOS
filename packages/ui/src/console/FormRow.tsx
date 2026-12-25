// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { createContext, useContext, useId, type ReactNode } from 'react';
import { InfoTip } from './Tip';

interface FieldProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
}

const FieldContext = createContext<FieldProps | null>(null);

/** What the FormRow around a control gives it: its id, its hint and whether it is wrong. */
export function useFieldProps(): FieldProps | undefined {
  return useContext(FieldContext) ?? undefined;
}

interface FormRowProps {
  label: string;
  /** A longer explanation, behind the "i". */
  info?: string;
  /** A short line under the control. */
  hint?: string;
  /** What is wrong and how to put it right. Replaces the hint. */
  error?: string;
  /** One control: the label points at it. */
  children: ReactNode;
}

export function FormRow({ label, info, hint, error, children }: FormRowProps) {
  const id = useId();
  const noteId = `${id}-note`;
  const note = error || hint;
  return (
    <div className="c-row">
      <div className="c-row__label">
        <label htmlFor={id}>{label}</label>
        {info && <InfoTip text={info} />}
      </div>
      <div className="c-row__control">
        <FieldContext.Provider
          value={{ id, 'aria-describedby': note ? noteId : undefined, 'aria-invalid': error ? true : undefined }}
        >
          {children}
        </FieldContext.Provider>
        {/* Always there, so an error that appears is read out. */}
        <p id={noteId} role="status" className={error ? 'c-row__note c-row__note--bad' : 'c-row__note'} hidden={!note}>
          {note}
        </p>
      </div>
    </div>
  );
}
