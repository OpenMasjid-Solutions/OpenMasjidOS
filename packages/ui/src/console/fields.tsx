// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import {
  forwardRef,
  useRef,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { Search } from 'lucide-react';
import { cn } from '../lib/cn';
import { useHeld } from './focus';
import { useFieldProps } from './FormRow';

/*
 * Native controls, styled. Inside a FormRow each takes its id, description and error from
 * the row; anywhere else give it an `aria-label` or a <label>.
 */

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...rest }, ref) {
    return <input ref={ref} type="text" {...useFieldProps()} {...rest} className={cn('c-input', className)} />;
  },
);

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function TextArea({ className, ...rest }, ref) {
    return <textarea ref={ref} rows={4} {...useFieldProps()} {...rest} className={cn('c-input', className)} />;
  },
);

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, ...rest }, ref) {
    return <select ref={ref} {...useFieldProps()} {...rest} className={cn('c-input', className)} />;
  },
);

interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** Its name and its placeholder, such as "Search devices". */
  label: string;
}

export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { value, onChange, label },
  ref,
) {
  return (
    <span className="c-search">
      <Search className="c-icon" aria-hidden />
      <input
        ref={ref}
        type="search"
        className="c-input"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </span>
  );
});

interface CheckboxProps {
  label: ReactNode;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}

export function Checkbox({ label, checked, onChange, disabled }: CheckboxProps) {
  const box = useRef<HTMLInputElement>(null);
  const held = useHeld(box, !!disabled);
  return (
    <label className="c-check">
      <input
        ref={box}
        type="checkbox"
        checked={checked}
        disabled={disabled && !held}
        aria-disabled={held || undefined}
        onChange={(e) => !held && onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

interface RadioGroupProps<T extends string> {
  /** Shared by the radios, so the arrow keys move between them. Unique on the page. */
  name: string;
  /** What is being chosen. */
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; disabled?: boolean }[];
}

export function RadioGroup<T extends string>({ name, label, value, onChange, options }: RadioGroupProps<T>) {
  return (
    <div role="radiogroup" className="c-radios" aria-label={label}>
      {options.map((o) => (
        <label key={o.value} className="c-check">
          <input
            type="radio"
            name={name}
            checked={o.value === value}
            disabled={o.disabled}
            onChange={() => onChange(o.value)}
          />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}
